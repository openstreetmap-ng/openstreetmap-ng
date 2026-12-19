from __future__ import annotations

from fastapi import APIRouter, HTTPException, Response
from starlette import status

from app.services.gps_tile_service import GpsTileService, parse_tile_coord

router = APIRouter(prefix='/gps/lines')


def _render_tile_response(
    z: str,
    x: str,
    y: str,
    fmt: str | None = None,
) -> Response:
    try:
        z_int = parse_tile_coord(z, 'zoom level')
        x_int = parse_tile_coord(x, 'tile x coordinate')
        y_int = parse_tile_coord(y, 'tile y coordinate')
        content, media_type = GpsTileService.render_tile(z_int, x_int, y_int, fmt)
    except (TypeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        ) from exc

    return Response(
        content=content,
        media_type=media_type,
        headers={'Cache-Control': 'public, max-age=300'},
    )


@router.get('/{z}/{x}/{y}.{fmt}')
async def get_gps_tile_with_format(
    z: str,
    x: str,
    y: str,
    fmt: str,
) -> Response:
    return _render_tile_response(z, x, y, fmt)


@router.get('/{z}/{x}/{y}')
async def get_gps_tile(
    z: str,
    x: str,
    y: str,
) -> Response:
    return _render_tile_response(z, x, y, None)
