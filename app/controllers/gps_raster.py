from asyncio import to_thread
from contextlib import aclosing

from fastapi import APIRouter, HTTPException, Response

from app.lib.geo.gps_raster import MAX_ZOOM, GPSRaster
from app.queries.gps_raster_query import GPSRasterQuery

router = APIRouter(prefix='/gps/lines')


@router.get('/{z}/{x}/{y}')
@router.get('/{z}/{x}/{y}.png')
async def gps_raster(z: str, x: str, y: str):
    if any(
        len(value) > 7 or not value.isascii() or not value.isdecimal()
        for value in (z, x, y)
    ):
        raise HTTPException(404, 'Invalid GPS tile')
    zoom, col, row = int(z), int(x), int(y)
    if zoom > MAX_ZOOM or max(col, row) >= 1 << zoom:
        raise HTTPException(404, 'Invalid GPS tile')

    raster = GPSRaster(zoom, col, row)
    async with aclosing(GPSRasterQuery.iter_blocks(zoom, col, row)) as batches:
        async for batch in batches:
            await to_thread(raster.draw, batch)
    png = await to_thread(raster.png)
    return Response(png, media_type='image/png', headers={'Cache-Control': 'no-store'})
