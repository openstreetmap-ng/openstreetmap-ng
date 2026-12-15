from httpx import AsyncClient

from app.lib.io.xml_codec import XMLToDict
from app.models.proto.element_pb2 import GetHistoryRequest, GetHistoryResponse
from app.models.proto.shared_pb2 import (
    ElementRef,
    ElementType,
    StandardPaginationRequest,
)


async def test_element_history_page_size(client: AsyncClient):
    client.headers['Authorization'] = 'User user1'
    r = await client.put(
        '/api/0.6/changeset/create',
        content=XMLToDict.unparse({
            'osm': {'changeset': {'tag': [{'@k': 'created_by', '@v': 'history test'}]}}
        }),
    )
    assert r.is_success, r.text
    changeset_id = int(r.text)

    node_id = 0
    for version in range(6):
        r = await client.put(
            f'/api/0.6/node/{node_id or "create"}',
            content=XMLToDict.unparse({
                'osm': {
                    'node': {
                        '@changeset': changeset_id,
                        **({'@version': version} if version else {}),
                        '@lon': 1,
                        '@lat': 2,
                        'tag': [{'@k': 'name', '@v': f'Name {version + 1}'}],
                    }
                }
            }),
        )
        assert r.is_success, r.text
        if not version:
            node_id = int(r.text)

    async def history(request: GetHistoryRequest):
        response = await client.post(
            '/rpc/element.Service/GetHistory',
            headers={'Content-Type': 'application/proto'},
            content=request.SerializeToString(),
        )
        assert response.is_success, response.text
        return GetHistoryResponse.FromString(response.content)

    ref = ElementRef(type=ElementType.node, id=node_id)
    default = await history(GetHistoryRequest(element=ref))
    assert default.state.page_size == 10
    assert len(default.elements) == 6

    first = await history(GetHistoryRequest(element=ref, page_size=5, tags_diff=True))
    assert first.state.known_total.num_pages == 2
    assert [e.ref.version for e in first.elements] == [6, 5, 4, 3, 2]
    assert first.elements[-1].tags_old['name'] == 'Name 1'

    second = await history(
        GetHistoryRequest(
            element=ref,
            page_size=5,
            tags_diff=True,
            state=StandardPaginationRequest(state=first.state, requested_page=2),
        )
    )
    assert [e.ref.version for e in second.elements] == [1]
