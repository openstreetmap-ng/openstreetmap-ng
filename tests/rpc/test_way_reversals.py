from httpx import AsyncClient

from app.models.proto.changeset_pb2 import (
    GetWayReversalsRequest,
    GetWayReversalsResponse,
)
from app.models.types import ChangesetId


async def _review(client: AsyncClient, changeset_id: int, *, oneway_only: bool = False):
    response = await client.post(
        '/rpc/changeset.Service/GetWayReversals',
        headers={'Content-Type': 'application/proto'},
        content=GetWayReversalsRequest(
            id=changeset_id, oneway_only=oneway_only
        ).SerializeToString(),
    )
    assert response.is_success, response.text
    return GetWayReversalsResponse.FromString(response.content)


async def test_way_reversals(client: AsyncClient, changeset_id: ChangesetId):
    r = await client.put(
        '/api/0.6/changeset/create',
        content=b'<osm><changeset><tag k="created_by" v="tests"/></changeset></osm>',
    )
    assert r.is_success, r.text
    other = int(r.text)

    nodes: list[int] = []
    for lon in range(1, 5):
        r = await client.put(
            '/api/0.6/node/create',
            content=f'<osm><node changeset="{other}" lat="1" lon="{lon}"/></osm>',
        )
        assert r.is_success, r.text
        nodes.append(int(r.text))
    a, b, c, d = nodes

    async def upload(
        target: int | str,
        changeset: int,
        version: int,
        refs: list[int],
        oneway: str = '',
    ):
        members = ''.join(f'<nd ref="{ref}"/>' for ref in refs)
        tag = f'<tag k="oneway" v="{oneway}"/>' if oneway else ''
        response = await client.put(
            f'/api/0.6/way/{target}',
            content=(
                f'<osm><way changeset="{changeset}" version="{version}">'
                f'{members}{tag}</way></osm>'
            ),
        )
        assert response.is_success, response.text
        return int(response.text)

    way_id = await upload('create', other, 0, [a, b, c], 'yes')
    await upload(way_id, changeset_id, 1, [c, b, a], '-1')
    await upload(way_id, other, 2, [a, b, d])
    await upload(way_id, changeset_id, 3, [d, b, a])
    await upload(way_id, changeset_id, 4, [a, c, d])  # Only the endpoints swap.
    await upload(way_id, changeset_id, 5, [a, b, c, a])
    await upload(way_id, changeset_id, 6, [a, c, b, a])
    await upload(way_id, changeset_id, 7, [a, b, a])
    await upload(way_id, changeset_id, 8, [a, b, a], 'yes')  # Unchanged palindrome.

    await upload(way_id, changeset_id, 9, [a, b, c, c], 'yes')
    await upload(way_id, changeset_id, 10, [c, c, b, a])

    result = await _review(client, changeset_id)
    assert [
        (e.id, e.version, e.segment.start, e.segment.end) for e in result.edits
    ] == [
        (way_id, 11, c, b),
        (way_id, 7, a, c),
        (way_id, 4, d, b),
        (way_id, 2, c, b),
    ]
    assert not result.edits[2].segment.HasField('oneway_before')
    tagged = await _review(client, changeset_id, oneway_only=True)
    assert list(tagged.edits) == [result.edits[0], result.edits[3]]
    assert not tagged.edits[0].segment.HasField('oneway_after')
    assert tagged.edits[1].segment.oneway_before == 'yes'
    assert tagged.edits[1].segment.oneway_after == '-1'
    assert not (await _review(client, other)).edits
