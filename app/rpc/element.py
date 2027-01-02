from asyncio import TaskGroup
from typing import override

from connectrpc.request import RequestContext
from psycopg.sql import SQL, Identifier
from shapely import get_coordinates

from app.config import (
    ELEMENT_HISTORY_PAGE_SIZE,
    MAP_QUERY_AREA_MAX_SIZE,
    MAP_QUERY_LEGACY_NODES_LIMIT,
)
from app.exceptions.context import raise_for
from app.format import FormatRender
from app.format.element_list import FormatElementList
from app.lib.geo.parse import parse_bbox
from app.lib.render.rich_text import process_rich_text_plain
from app.lib.standard.pagination import sp_num_pages, sp_paginate_query
from app.lib.text.feature_icon import features_icons
from app.lib.text.feature_name import features_names
from app.lib.text.translation import t
from app.models.db.changeset import Changeset
from app.models.db.element import Element
from app.models.db.user import user_proto
from app.models.element import ElementId
from app.models.proto.element_connect import (
    Service,
    ServiceASGIApplication,
)
from app.models.proto.element_pb2 import (
    Data,
    GetDiffRequest,
    GetDiffResponse,
    GetHistoryRequest,
    GetHistoryResponse,
    GetMapRequest,
    GetMapResponse,
    GetRequest,
    GetResponse,
    RenderData,
)
from app.models.proto.shared_pb2 import (
    ElementIcon,
    ElementType,
    ElementVersionRef,
    LonLat,
)
from app.models.types import SequenceId
from app.queries.changeset_query import ChangesetQuery
from app.queries.element_query import ElementQuery
from app.queries.user_query import UserQuery
from speedup import split_typed_element_id, typed_element_id


class _Service(Service):
    @override
    async def get_map(self, request: GetMapRequest, ctx: RequestContext):
        geometry = parse_bbox(request.bbox)
        if geometry.area > MAP_QUERY_AREA_MAX_SIZE:
            raise_for.map_query_area_too_big()

        if request.limit:
            limit = min(request.limit, MAP_QUERY_LEGACY_NODES_LIMIT)
            nodes_limit = limit + 1
            legacy_nodes_limit = False
        else:
            limit = 0
            nodes_limit = MAP_QUERY_LEGACY_NODES_LIMIT
            legacy_nodes_limit = True

        elements = await ElementQuery.find_by_geom(
            geometry,
            partial_ways=True,
            include_relations=False,
            nodes_limit=nodes_limit,
            legacy_nodes_limit=legacy_nodes_limit,
        )

        if limit and len(elements) > limit:
            return GetMapResponse(render=RenderData(), too_much_data=True)

        return GetMapResponse(
            render=FormatRender.encode_elements(elements, detailed=True, areas=False)
        )

    @override
    async def get(self, request: GetRequest, ctx: RequestContext):
        ref_kind = request.WhichOneof('ref')
        ref: ElementVersionRef = getattr(request, ref_kind)
        tid = typed_element_id(ElementType.Name(ref.type), ElementId(ref.id))

        at_sequence_id = await ElementQuery.get_current_sequence_id()

        if ref_kind == 'version':
            versioned_tid = (tid, ref.version)
            elements = await ElementQuery.find_by_versioned_refs(
                [versioned_tid], at_sequence_id=at_sequence_id, limit=1
            )
        else:
            elements = await ElementQuery.find_by_refs(
                [tid], at_sequence_id=at_sequence_id, limit=1
            )

        element = next(iter(elements), None)
        if element is None:
            raise_for.element_not_found(tid)

        return GetResponse(
            element=await _build_data(
                element,
                at_sequence_id,
                include_parents_entries=ref_kind == 'element' or element['latest'],
            )
        )

    @override
    async def get_diff(self, request: GetDiffRequest, ctx: RequestContext):
        ref = request.ref
        tid = typed_element_id(ElementType.Name(ref.type), ElementId(ref.id))
        refs = [(tid, ref.version)]
        if ref.version > 1:
            refs.append((tid, ref.version - 1))

        elements = await ElementQuery.find_by_versioned_refs(refs, limit=len(refs))
        by_version = {e['version']: e for e in elements}
        if len(by_version) != len(refs):
            raise_for.element_not_found(tid)

        # Resolve members on either side of this particular edit. A node in
        # a way may have moved since the way's previous version, or again
        # after the changeset closed.
        after = by_version[ref.version]
        sequence = after['sequence_id']
        async with TaskGroup() as tg:
            after_t = tg.create_task(_build_diff_revision(after, sequence))
            before_t = (
                tg.create_task(
                    _build_diff_revision(
                        by_version[ref.version - 1], SequenceId(sequence - 1)
                    )
                )
                if ref.version > 1
                else None
            )

        return GetDiffResponse(
            before=before_t.result() if before_t is not None else None,
            after=after_t.result(),
        )

    @override
    async def get_history(self, request: GetHistoryRequest, ctx: RequestContext):
        element_type = ElementType.Name(request.element.type)
        id = ElementId(request.element.id)
        tid = typed_element_id(element_type, id)

        elements, state = await sp_paginate_query(
            Element,
            request.state,
            select=SQL('*'),
            from_=Identifier('element'),
            where=t'typed_id = {tid}',
            cursor_key='sequence_id',
            id_key='version',
            page_size=ELEMENT_HISTORY_PAGE_SIZE,
            cursor_kind='id',
            order_dir='desc',
        )

        if state.snapshot_max_id == 0:
            raise_for.element_not_found(tid)

        at_sequence_id = SequenceId(state.u64.snapshot)

        num_items = state.snapshot_max_id
        state.known_total.num_items = num_items
        state.known_total.num_pages = sp_num_pages(
            num_items=num_items, page_size=ELEMENT_HISTORY_PAGE_SIZE
        )

        if not elements:
            return GetHistoryResponse(state=state)

        changeset_ids = list({e['changeset_id'] for e in elements})

        async with TaskGroup() as tg:
            changesets_t = tg.create_task(ChangesetQuery.find_by_ids(changeset_ids))
            previous_t = (
                tg.create_task(
                    ElementQuery.find_by_versioned_refs(
                        [(tid, elements[-1]['version'] - 1)],
                        at_sequence_id=at_sequence_id,
                        limit=1,
                    )
                )
                if request.tags_diff and elements[-1]['version'] > 1
                else None
            )

        changesets = changesets_t.result()
        await UserQuery.resolve_users(changesets)
        changeset_id_map = {c['id']: c for c in changesets}

        async with TaskGroup() as tg:

            async def data_task(element):
                changeset = changeset_id_map.get(element['changeset_id'])
                assert changeset is not None, 'Parent changeset must exist'
                return await _build_data(
                    element,
                    at_sequence_id,
                    changeset=changeset,
                    include_members_entries=False,
                    include_parents_entries=False,
                )

            elements_tasks = [
                tg.create_task(data_task(element)) for element in elements
            ]

        elements_data = [task.result() for task in elements_tasks]

        if request.tags_diff:
            if previous_t is not None:
                previous = previous_t.result()
                previous_tags = (previous[0]['tags'] or {}) if previous else {}
            else:
                previous_tags = None

            for index, element_data in enumerate(elements_data, 1):
                older_tags = (
                    elements[index]['tags'] or {}
                    if index < len(elements)
                    else previous_tags
                )
                if older_tags is not None:
                    element_data.tags_old.update(older_tags)

        response = GetHistoryResponse()
        response.state.CopyFrom(state)
        for element_data in elements_data:
            response.elements.add().CopyFrom(element_data)
        return response


service = _Service()
asgi_app_cls = ServiceASGIApplication


async def _build_diff_revision(element: Element, at_sequence_id: SequenceId):
    type, id = split_typed_element_id(element['typed_id'])
    location = None
    if (point := element['point']) is not None:
        x, y = get_coordinates(point)[0].tolist()
        location = GetDiffResponse.Revision.Location(lon=round(x, 7), lat=round(y, 7))

    return GetDiffResponse.Revision(
        ref=ElementVersionRef(type=type, id=id, version=element['version']),
        visible=element['visible'],
        tags=element['tags'] or {},
        context=await _build_context(
            element,
            at_sequence_id,
            include_members_entries=True,
            include_parents_entries=False,
        ),
        location=location,
    )


async def _build_data(
    element: Element,
    at_sequence_id: SequenceId,
    *,
    changeset: Changeset | None = None,
    include_members_entries: bool = True,
    include_parents_entries: bool = True,
):
    type, id = split_typed_element_id(element['typed_id'])
    version = element['version']

    async with TaskGroup() as tg:
        context_t = tg.create_task(
            _build_context(
                element,
                at_sequence_id,
                include_members_entries=include_members_entries,
                include_parents_entries=include_parents_entries,
            )
        )
        if changeset is None:
            changeset = await ChangesetQuery.find_by_id(element['changeset_id'])
            assert changeset is not None, 'Parent changeset must exist'
            await UserQuery.resolve_users([changeset])

    comment_text = changeset['tags'].get('comment') or t('browse.no_comment')
    comment_html = process_rich_text_plain(comment_text)

    if (point := element['point']) is not None:
        x, y = get_coordinates(point)[0].tolist()
        location = (x, y)
    else:
        location = None

    prev_version = version - 1 if version > 1 else None
    next_version = version + 1 if not element['latest'] else None
    icon = features_icons([element])[0]
    name = features_names([element])[0]

    return Data(
        ref=ElementVersionRef(type=type, id=id, version=version),
        visible=element['visible'],
        name=name,
        icon=(
            ElementIcon(icon=icon.filename, title=icon.title)
            if icon is not None
            else None
        ),
        tags=element['tags'] or {},
        context=context_t.result(),
        changeset=Data.Changeset(
            id=element['changeset_id'],
            user=user_proto(changeset.get('user')),
            created_at=int(changeset['created_at'].timestamp()),
            comment_rich=comment_html,
        ),
        prev_version=prev_version,
        next_version=next_version,
        location=(
            LonLat(lon=location[0], lat=location[1])  #
            if location is not None
            else None
        ),
    )


async def _build_context(
    element: Element,
    at_sequence_id: SequenceId,
    *,
    include_members_entries: bool,
    include_parents_entries: bool,
):
    if not element['visible']:
        return Data.Context(render=RenderData())

    async def members_task():
        members = element['members']
        members_elements = await ElementQuery.find_by_refs(
            members,
            at_sequence_id=at_sequence_id,
            recurse_ways=True,
            sort_dir='asc',
            limit=None,
        )
        full_data = [element, *members_elements]
        element_members = (
            FormatElementList.element_members(
                members, element['members_roles'], members_elements
            )
            if include_members_entries
            else ()
        )
        render_data = FormatRender.encode_elements(full_data, detailed=True)
        return element_members, render_data

    async def parents_task():
        tid = element['typed_id']
        element_parents = await ElementQuery.find_parents_by_refs(
            [tid],
            at_sequence_id=at_sequence_id,
            limit=None,
        )
        return FormatElementList.element_parents(tid, element_parents)

    async with TaskGroup() as tg:
        members_t = tg.create_task(members_task())
        parents = await parents_task() if include_parents_entries else ()

    members, render = members_t.result()
    result = Data.Context(render=render)
    result.members.extend(members)
    result.parents.extend(parents)
    return result
