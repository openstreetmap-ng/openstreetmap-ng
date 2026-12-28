from collections.abc import AsyncGenerator

from app.db import db
from app.lib.geo.gps_raster import Block


class GPSRasterQuery:
    @staticmethod
    async def iter_blocks(z: int, x: int, y: int) -> AsyncGenerator[list[Block]]:
        """Select overlapping public trace blocks in the relevant world copies."""
        scale = 1 << z
        left, right = x / scale, (x + 1) / scale
        top, bottom = y / scale, (y + 1) / scale
        async with db() as conn, conn.cursor(name='gps_trace_blocks') as cursor:
            await cursor.execute(t"""
                SELECT copies.dx, b.edges
                FROM (VALUES (-1), (0), (1)) AS copies(dx)
                JOIN gps_trace_block b ON b.bounds && box(
                    point({left} - copies.dx, {top}),
                    point({right} - copies.dx, {bottom})
                )
                JOIN trace t ON t.id = b.trace_id
                WHERE t.visibility IN ('public', 'identifiable')
            """)
            while batch := await cursor.fetchmany(128):
                yield batch
