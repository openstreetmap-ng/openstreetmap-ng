import pytest
from httpx import AsyncClient
from shapely import Point

from app.models.db.element import ElementInit
from app.models.element import ElementId
from app.models.proto.element_pb2 import GetHistoryRequest, GetHistoryResponse
from app.models.proto.shared_pb2 import ElementRef, StandardPaginationRequest
from app.models.types import ChangesetId
from app.services.optimistic_diff import OptimisticDiff
from speedup import element_id, typed_element_id


async def _get_history(client: AsyncClient, request: GetHistoryRequest):
    return await client.post(
        '/rpc/element.Service/GetHistory',
        headers={'Content-Type': 'application/proto'},
        content=request.SerializeToString(),
    )


@pytest.mark.parametrize('page_size', [None, 10, 25, 50])
async def test_element_history_pagination(
    client: AsyncClient, changeset_id: ChangesetId, page_size: int | None
):
    size = page_size or 10
    tid = typed_element_id('node', ElementId(-1))
    versions: list[ElementInit] = [
        {
            'typed_id': tid,
            'changeset_id': changeset_id,
            'version': version,
            'visible': True,
            'tags': {'name': str(version)},
            'point': Point(0, 0),
            'members': None,
            'members_roles': None,
        }
        for version in range(1, size + 2)
    ]
    assigned = await OptimisticDiff.run(versions)
    request = GetHistoryRequest(
        element=ElementRef(type='node', id=element_id(assigned[tid][0])),
        tags_diff=True,
        page_size=page_size,
    )

    r = await _get_history(client, request)
    assert r.is_success, r.text
    first = GetHistoryResponse.FromString(r.content)
    assert first.state.page_size == size
    assert first.state.known_total.num_items == size + 1
    assert first.state.known_total.num_pages == 2
    assert [e.ref.version for e in first.elements] == list(range(size + 1, 1, -1))

    request.state.CopyFrom(
        StandardPaginationRequest(state=first.state, requested_page=2)
    )
    r = await _get_history(client, request)
    assert r.is_success, r.text
    second = GetHistoryResponse.FromString(r.content)
    assert second.state.current_page == 2
    assert [e.ref.version for e in second.elements] == [1]
    assert first.elements[-1].tags_old == second.elements[0].tags == {'name': '1'}
    assert not second.elements[0].tags_old

    request.state.CopyFrom(
        StandardPaginationRequest(state=second.state, requested_page=1)
    )
    r = await _get_history(client, request)
    assert r.is_success, r.text
    assert GetHistoryResponse.FromString(r.content) == first


@pytest.mark.parametrize('page_size', [0, 11, 51])
async def test_element_history_invalid_page_size(client: AsyncClient, page_size: int):
    request = GetHistoryRequest(
        element=ElementRef(type='node', id=1), page_size=page_size
    )
    r = await _get_history(client, request)
    assert r.status_code == 400, r.text
