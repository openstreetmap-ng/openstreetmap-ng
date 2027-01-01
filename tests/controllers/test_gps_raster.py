from io import BytesIO

import pytest
from httpx import AsyncClient
from PIL import Image

from app.db import db


@pytest.mark.parametrize(
    'path', ['-1/0/0', '21/0/0', '2/4/0', '2/1/4.png', '0/0/0.jpg', '0/0/0.png.png']
)
async def test_bad_tile_coordinates(client: AsyncClient, path: str):
    response = await client.get(f'/gps/lines/{path}')
    assert response.status_code == 404


async def test_tile_visibility_and_overlap(client: AsyncClient):
    # The segment spans the requested tile with both endpoints outside.
    path = '/gps/lines/12/1024/2048'

    async def alpha(suffix: str = '') -> bytes:
        response = await client.get(path + suffix)
        assert response.status_code == 200
        assert response.headers['content-type'] == 'image/png'
        with Image.open(BytesIO(response.content)) as image:
            assert image.format == 'PNG'
            assert image.size == (256, 256)
            return image.getchannel('A').tobytes()

    async def insert(visibility: str) -> int:
        async with db(True) as conn:
            result = await conn.execute(t"""
                INSERT INTO trace
                    (user_id, name, description, tags, visibility, file_id, size, segments)
                VALUES (1, 'tile.gpx', 'Synthetic crossing', '{{}}', {visibility},
                    'gps-tile-test', 2,
                    ST_GeomFromText('MULTILINESTRING((-90.1 0,-89.8 0))', 4326))
                RETURNING id
            """)
            row = await result.fetchone()
            assert row is not None
            return row[0]

    baseline = await alpha()
    assert baseline == await alpha('.png')
    assert not all(baseline[:256])
    ids: list[int] = []
    try:
        ids.append(await insert('private'))
        ids.append(await insert('trackable'))
        assert await alpha() == baseline

        async with db(True) as conn:
            await conn.execute(
                t"UPDATE trace SET visibility = 'public' WHERE id = {ids[0]}"
            )
        visible = await alpha('.png')
        assert all(visible[:256])
        assert visible[256:] == baseline[256:]

        ids.append(await insert('identifiable'))
        async with db(True) as conn:
            await conn.execute(t'DELETE FROM trace WHERE id = {ids[0]}')
        assert await alpha() == visible

        async with db(True) as conn:
            await conn.execute(
                t"UPDATE trace SET visibility = 'private' WHERE id = {ids[2]}"
            )
        assert await alpha() == baseline
    finally:
        async with db(True) as conn:
            await conn.execute(t'DELETE FROM trace WHERE id = ANY({ids})')
