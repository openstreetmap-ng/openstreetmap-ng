import pytest
from httpx import AsyncClient
from shapely import Point

from app.models.db.element import ElementInit
from app.models.element import ElementId
from app.models.proto.element_pb2 import GetTagHistoryRequest, GetTagHistoryResponse
from app.models.proto.shared_pb2 import ElementRef
from app.models.types import ChangesetId
from app.services.optimistic_diff import OptimisticDiff
from speedup import element_id, typed_element_id


async def _get_tag_history(client: AsyncClient, id: int, limit: int):
    return await client.post(
        '/rpc/element.Service/GetTagHistory',
        headers={'Content-Type': 'application/proto'},
        content=GetTagHistoryRequest(
            element=ElementRef(type='node', id=id), limit=limit
        ).SerializeToString(),
    )


async def test_tag_history(client: AsyncClient, changeset_id: ChangesetId):
    tid = typed_element_id('node', ElementId(-1))
    nodes: list[ElementInit] = [
        {
            'changeset_id': changeset_id,
            'typed_id': tid,
            'version': version,
            'visible': version != 3,
            'tags': tags,
            'point': Point(1, 2) if version != 3 else None,
            'members': None,
            'members_roles': None,
        }
        for version, tags in enumerate(({'name': 'A'}, None, None, {'name': 'B'}), 1)
    ]
    assigned = await OptimisticDiff.run(nodes)
    id = element_id(assigned[tid][0])

    r = await _get_tag_history(client, id, 50)
    assert r.is_success, r.text
    versions = GetTagHistoryResponse.FromString(r.content).versions
    assert [(v.version, v.visible, dict(v.tags)) for v in versions] == [
        (4, True, {'name': 'B'}),
        (3, False, {}),
        (2, True, {}),
        (1, True, {'name': 'A'}),
    ]

    r = await _get_tag_history(client, id, 1)
    assert r.is_success, r.text
    assert list(GetTagHistoryResponse.FromString(r.content).versions) == [versions[0]]


@pytest.mark.parametrize('limit', [0, 51])
async def test_tag_history_invalid_limit(client: AsyncClient, limit: int):
    r = await _get_tag_history(client, 1, limit)
    assert r.status_code == 400, r.text


async def test_tag_history_not_found(client: AsyncClient):
    r = await _get_tag_history(client, 10**15, 1)
    assert r.status_code == 404, r.text
