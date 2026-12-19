from httpx import AsyncClient
from shapely import Point

from app.models.db.element import ElementInit
from app.models.element import ElementId, TypedElementId
from app.models.proto.changeset_pb2 import GetTagDiffRequest, GetTagDiffResponse
from app.models.proto.shared_pb2 import ElementType, StandardPaginationRequest
from app.models.types import ChangesetId
from app.services.optimistic_diff import OptimisticDiff
from speedup import element_id, typed_element_id


async def _diff(
    client: AsyncClient,
    changeset_id: ChangesetId,
    state: StandardPaginationRequest | None = None,
):
    r = await client.post(
        '/rpc/changeset.Service/GetTagDiff',
        headers={'Content-Type': 'application/proto'},
        content=GetTagDiffRequest(id=changeset_id, state=state).SerializeToString(),
    )
    assert r.is_success, r.text
    return GetTagDiffResponse.FromString(r.content)


async def test_changeset_tag_diff(client: AsyncClient, changeset_id: ChangesetId):
    empty = await _diff(client, changeset_id)
    assert not empty.edits
    assert empty.state.known_total.num_items == 0

    node: ElementInit = {
        'changeset_id': changeset_id,
        'typed_id': typed_element_id('node', ElementId(-1)),
        'version': 1,
        'visible': True,
        'tags': {'name': 'Old', 'keep': 'yes', 'remove': 'yes'},
        'point': Point(1, 2),
        'members': None,
        'members_roles': None,
    }
    way: ElementInit = {
        **node,
        'typed_id': typed_element_id('way', ElementId(-1)),
        'tags': None,
        'point': None,
        'members': [node['typed_id']],
    }
    relation: ElementInit = {
        **way,
        'typed_id': typed_element_id('relation', ElementId(-1)),
        'members': [way['typed_id']],
        'members_roles': ['outer'],
        'tags': {'name': 'Park'},
    }
    await OptimisticDiff.run([
        node,
        way,
        relation,
        {**node, 'version': 2, 'point': Point(2, 2)},
        {**way, 'version': 2, 'tags': {'name': 'Path'}},
        {**node, 'version': 3, 'tags': {'name': 'New', 'keep': 'yes', 'add': 'yes'}},
        {
            **relation,
            'version': 2,
            'visible': False,
            'tags': None,
            'members': None,
            'members_roles': None,
        },
    ])

    page = await _diff(client, changeset_id)
    assert [(e.ref.type, e.ref.version) for e in page.edits] == [
        (ElementType.node, 1),
        (ElementType.way, 1),
        (ElementType.relation, 1),
        (ElementType.node, 2),
        (ElementType.way, 2),
        (ElementType.node, 3),
        (ElementType.relation, 2),
    ]
    assert not any(e.previous_unavailable for e in page.edits)
    created, _, _, moved, tagged, renamed, deleted = page.edits
    assert not created.tags_old and created.tags == node['tags']
    assert not moved.tags_old and not moved.tags
    assert not tagged.tags_old and tagged.tags == {'name': 'Path'}
    assert renamed.tags_old == {'name': 'Old', 'remove': 'yes'}
    assert renamed.tags == {'name': 'New', 'add': 'yes'}
    assert not deleted.visible and not deleted.tags
    assert deleted.tags_old == {'name': 'Park'}


async def test_changeset_tag_diff_page_boundary(
    client: AsyncClient, changeset_id: ChangesetId
):
    def revision(cs: ChangesetId, tid: TypedElementId, version: int) -> ElementInit:
        return {
            'changeset_id': cs,
            'typed_id': tid,
            'version': version,
            'visible': True,
            'tags': {'name': f'Name {version}'},
            'point': Point(1, 2),
            'members': None,
            'members_roles': None,
        }

    local_id = typed_element_id('node', ElementId(-1))
    assigned = await OptimisticDiff.run([
        revision(changeset_id, local_id, v) for v in range(1, 21)
    ])
    tid = assigned[local_id][0]
    # v21 belongs to a different changeset, but is still the baseline for v22.
    r = await client.put(
        '/api/0.6/changeset/create',
        content=b'<osm><changeset><tag k="created_by" v="tests"/></changeset></osm>',
    )
    assert r.is_success, r.text
    await OptimisticDiff.run([revision(ChangesetId(int(r.text)), tid, 21)])
    await OptimisticDiff.run([revision(changeset_id, tid, 22)])
    first = await _diff(client, changeset_id)
    assert [e.ref.version for e in first.edits] == list(range(1, 21))
    assert first.state.known_total.num_items == 21

    await OptimisticDiff.run([revision(changeset_id, tid, 23)])
    second = await _diff(
        client,
        changeset_id,
        StandardPaginationRequest(state=first.state, requested_page=2),
    )
    (edit,) = second.edits
    assert edit.ref.id == element_id(tid)
    assert edit.ref.version == 22
    assert edit.tags_old == {'name': 'Name 21'}
    assert edit.tags == {'name': 'Name 22'}
    assert (await _diff(client, changeset_id)).state.known_total.num_items == 22
