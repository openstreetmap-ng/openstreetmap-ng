import pytest
from httpx import AsyncClient
from polyline_rs import decode_lonlat
from shapely import Point

from app.models.db.element import ElementInit
from app.models.element import ElementId
from app.models.proto.element_pb2 import GetDiffRequest, GetDiffResponse
from app.models.proto.shared_pb2 import ElementVersionRef
from app.models.types import ChangesetId
from app.services.optimistic_diff import OptimisticDiff
from speedup import element_id, typed_element_id


async def _get_diff(client: AsyncClient, ref: ElementVersionRef | None):
    return await client.post(
        '/rpc/element.Service/GetDiff',
        headers={'Content-Type': 'application/proto'},
        content=GetDiffRequest(ref=ref).SerializeToString(),
    )


async def test_diff_node_history(client: AsyncClient, changeset_id: ChangesetId):
    tid = typed_element_id('node', ElementId(-1))
    node: ElementInit = {
        'typed_id': tid,
        'changeset_id': changeset_id,
        'version': 1,
        'visible': True,
        'tags': {'name': 'Old', 'shop': 'books'},
        'point': Point(119.1234567, 2),
        'members': None,
        'members_roles': None,
    }
    assigned = await OptimisticDiff.run([
        node,
        # The two longitudes collapse to the same float32 value.
        {**node, 'version': 2, 'tags': {'name': 'New'}, 'point': Point(119.1234568, 2)},
        {**node, 'version': 3, 'visible': False, 'tags': None, 'point': None},
    ])
    node_id = element_id(assigned[tid][0])

    async def diff(version: int):
        ref = ElementVersionRef(type='node', id=node_id, version=version)
        r = await _get_diff(client, ref)
        assert r.is_success, r.text
        result = GetDiffResponse.FromString(r.content)
        assert result.after.ref == ref
        return result

    created = await diff(1)
    assert not created.HasField('before')
    assert created.after.visible
    assert created.after.tags == {'name': 'Old', 'shop': 'books'}
    assert created.after.location == GetDiffResponse.Revision.Location(
        lon=119.1234567, lat=2
    )

    modified = await diff(2)
    assert modified.before == created.after
    assert modified.after.visible
    assert modified.after.tags == {'name': 'New'}
    assert modified.after.location == GetDiffResponse.Revision.Location(
        lon=119.1234568, lat=2
    )
    assert modified.before.location.lon != modified.after.location.lon

    deleted = await diff(3)
    assert deleted.before == modified.after
    assert not deleted.after.visible
    assert not deleted.after.tags
    assert not deleted.after.HasField('location')
    assert not deleted.after.context.render.nodes

    r = await _get_diff(client, ElementVersionRef(type='node', id=node_id, version=4))
    assert r.status_code == 404, r.text


async def test_diff_way_uses_edit_time_nodes(
    client: AsyncClient, changeset_id: ChangesetId
):
    a = typed_element_id('node', ElementId(-1))
    b = typed_element_id('node', ElementId(-2))
    way_tid = typed_element_id('way', ElementId(-1))
    node: ElementInit = {
        'typed_id': a,
        'changeset_id': changeset_id,
        'version': 1,
        'visible': True,
        'tags': {},
        'point': Point(1, 2),
        'members': None,
        'members_roles': None,
    }
    way: ElementInit = {
        **node,
        'typed_id': way_tid,
        'tags': {'highway': 'path'},
        'point': None,
        'members': [a, b],
    }
    # The way is reversed after A moves once, then A moves again.
    assigned = await OptimisticDiff.run([
        node,
        {**node, 'typed_id': b, 'point': Point(3, 4)},
        way,
        {**node, 'version': 2, 'point': Point(5, 6)},
        {**way, 'version': 2, 'members': [b, a]},
        {**node, 'version': 3, 'point': Point(7, 8)},
    ])
    way_id = element_id(assigned[way_tid][0])
    r = await _get_diff(client, ElementVersionRef(type='way', id=way_id, version=2))
    assert r.is_success, r.text
    result = GetDiffResponse.FromString(r.content)
    before, after = result.before.context, result.after.context
    a_id, b_id = element_id(assigned[a][0]), element_id(assigned[b][0])
    assert [m.ref.id for m in before.members] == [a_id, b_id]
    assert [m.ref.id for m in after.members] == [b_id, a_id]
    assert decode_lonlat(before.render.ways[0].line, 6) == [(5, 6), (3, 4)]
    assert decode_lonlat(after.render.ways[0].line, 6) == [(3, 4), (5, 6)]


@pytest.mark.parametrize('ref', [None, ElementVersionRef(type='node', id=1)])
async def test_diff_requires_version(
    client: AsyncClient, ref: ElementVersionRef | None
):
    r = await _get_diff(client, ref)
    assert r.status_code == 400, r.text
