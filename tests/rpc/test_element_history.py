import pytest
from httpx import AsyncClient
from shapely import Point

from app.models.db.element import ElementInit
from app.models.element import ElementId
from app.models.proto.element_pb2 import (
    GetHistoryRequest,
    GetHistoryResponse,
    GetHistorySummaryRequest,
    GetHistorySummaryResponse,
)
from app.models.proto.shared_pb2 import ElementRef, ElementType
from app.models.types import ChangesetId
from app.services.optimistic_diff import OptimisticDiff
from speedup import element_id, typed_element_id

_HEADERS = {'Content-Type': 'application/proto'}
_URL = '/rpc/element.Service/GetHistorySummary'
_CHANGE = GetHistorySummaryResponse.Change


async def _summary(client: AsyncClient, ref: ElementRef, limit: int):
    r = await client.post(
        _URL,
        headers=_HEADERS,
        content=GetHistorySummaryRequest(element=ref, limit=limit).SerializeToString(),
    )
    assert r.is_success, r.text
    return GetHistorySummaryResponse.FromString(r.content).revisions


async def test_node_history_summary(client: AsyncClient, changeset_id: ChangesetId):
    tid = typed_element_id('node', ElementId(-1))
    node: ElementInit = {
        'changeset_id': changeset_id,
        'typed_id': tid,
        'version': 1,
        'visible': True,
        'tags': None,
        'point': Point(1, 2),
        'members': None,
        'members_roles': None,
    }
    moved: ElementInit = {**node, 'version': 2, 'point': Point(1, 3)}
    tagged: ElementInit = {**node, 'version': 3, 'tags': {'name': 'Oak'}}
    assigned = await OptimisticDiff.run([node, moved, tagged])
    ref = ElementRef(type=ElementType.node, id=element_id(assigned[tid][0]))

    # The oldest returned edit must still be compared with v1 outside the limit.
    revisions = await _summary(client, ref, 2)
    assert [r.ref.version for r in revisions] == [3, 2]
    assert list(revisions[0].changes) == [_CHANGE.tags, _CHANGE.location]
    assert list(revisions[1].changes) == [_CHANGE.location]
    assert all(r.changeset_id == changeset_id and r.ref.id == ref.id for r in revisions)
    assert list((await _summary(client, ref, 50))[-1].changes) == [_CHANGE.created]

    # Switching back to the default view still returns the regular tag diff.
    r = await client.post(
        '/rpc/element.Service/GetHistory',
        headers=_HEADERS,
        content=GetHistoryRequest(element=ref, tags_diff=True).SerializeToString(),
    )
    assert r.is_success, r.text
    page = GetHistoryResponse.FromString(r.content)
    assert [e.ref.version for e in page.elements] == [3, 2, 1]
    assert page.elements[0].tags['name'] == 'Oak'
    assert not page.elements[0].tags_old


async def test_relation_history_summary(client: AsyncClient, changeset_id: ChangesetId):
    first = typed_element_id('node', ElementId(-1))
    second = typed_element_id('node', ElementId(-2))
    tid = typed_element_id('relation', ElementId(-1))
    node: ElementInit = {
        'changeset_id': changeset_id,
        'typed_id': first,
        'version': 1,
        'visible': True,
        'tags': None,
        'point': Point(1, 2),
        'members': None,
        'members_roles': None,
    }
    relation: ElementInit = {
        **node,
        'typed_id': tid,
        'point': None,
        'members': [first, second],
        'members_roles': ['stop', 'stop'],
    }
    reordered: ElementInit = {**relation, 'version': 2, 'members': [second, first]}
    assigned = await OptimisticDiff.run([
        node,
        {**node, 'typed_id': second, 'point': Point(3, 4)},
        relation,
        reordered,
        {**reordered, 'version': 3, 'members_roles': ['stop', 'platform']},
        {**relation, 'version': 4, 'members_roles': ['platform', 'platform']},
    ])
    ref = ElementRef(type=ElementType.relation, id=element_id(assigned[tid][0]))
    revisions = await _summary(client, ref, 10)
    assert [list(r.changes) for r in revisions] == [
        [_CHANGE.members, _CHANGE.roles],
        [_CHANGE.roles],
        [_CHANGE.members],
        [_CHANGE.created],
    ]


@pytest.mark.parametrize('limit', [0, 51])
async def test_history_summary_limit(client: AsyncClient, limit: int):
    request = GetHistorySummaryRequest(element=ElementRef(id=1), limit=limit)
    r = await client.post(_URL, headers=_HEADERS, content=request.SerializeToString())
    assert r.status_code == 400
