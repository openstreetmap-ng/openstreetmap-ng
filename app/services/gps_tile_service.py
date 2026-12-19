"""Built-in incremental GPS raster tile engine and service."""

from __future__ import annotations

import math
import struct
import zlib
from collections.abc import Iterable, Mapping, Sequence

TILE_SIZE = 256
MIN_ZOOM = 0
MAX_ZOOM = 16
MAX_MERCATOR_LAT = 85.0511287798066
PUBLIC_TILE_VISIBILITIES = frozenset({'identifiable', 'public'})
SUPPORTED_FORMATS = frozenset({'png'})

_PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'
_DEFAULT_LINE_RGB = (0, 110, 255)
_BASE_ALPHA = 110
_ALPHA_LOG_STEP = 35

Point2D = tuple[float, float]
PixelCoord = tuple[int, int]
TileCoord = tuple[int, int]


_MAX_COORD_DIGITS = 18


def parse_tile_coord(raw: str, label: str = 'coordinate') -> int:
    """Parse a signed ASCII base-10 integer tile path parameter."""
    digits = raw[1:] if raw.startswith(('-', '+')) else raw
    if (
        not digits
        or len(digits) > _MAX_COORD_DIGITS
        or not digits.isascii()
        or not digits.isdigit()
    ):
        raise ValueError(f'Invalid {label}: {raw!r}')
    return int(raw, 10)


def is_tile_visible(visibility: str) -> bool:
    """Return True when traces with this visibility appear on public GPS tiles."""
    return visibility in PUBLIC_TILE_VISIBILITIES


def validate_tile_coords(
    z: int,
    x: int,
    y: int,
    fmt: str | None = None,
    *,
    min_zoom: int = MIN_ZOOM,
    max_zoom: int = MAX_ZOOM,
) -> str:
    """Validate Web Mercator tile coordinates and optional output format suffix."""
    if isinstance(z, bool) or not isinstance(z, int):
        raise TypeError(f'Invalid zoom level: {z!r}')
    if isinstance(x, bool) or not isinstance(x, int):
        raise TypeError(f'Invalid tile x coordinate: {x!r}')
    if isinstance(y, bool) or not isinstance(y, int):
        raise TypeError(f'Invalid tile y coordinate: {y!r}')
    if z < min_zoom or z > max_zoom:
        raise ValueError(f'Zoom level must be between {min_zoom} and {max_zoom}')

    limit = 1 << z
    if x < 0 or x >= limit:
        raise ValueError(f'Tile x must be in [0, {limit - 1}] for zoom {z}')
    if y < 0 or y >= limit:
        raise ValueError(f'Tile y must be in [0, {limit - 1}] for zoom {z}')

    normalized_fmt = 'png' if not fmt else fmt.lstrip('.').lower()
    if normalized_fmt not in SUPPORTED_FORMATS:
        raise ValueError(f'Unsupported tile format: {normalized_fmt!r}')
    return normalized_fmt


def lonlat_to_world_pixel(
    lon: float,
    lat: float,
    z: int = MAX_ZOOM,
    tile_size: int = TILE_SIZE,
) -> PixelCoord:
    """Project WGS84 (lon, lat) into global Web Mercator pixel coordinates at zoom z."""
    if not (math.isfinite(lon) and math.isfinite(lat)):
        raise ValueError(f'Non-finite coordinate: ({lon!r}, {lat!r})')

    world_px = (1 << z) * tile_size
    wrapped_lon = ((lon + 180.0) % 360.0) - 180.0
    x = math.floor(((wrapped_lon + 180.0) / 360.0) * world_px) % world_px

    clamped_lat = max(-MAX_MERCATOR_LAT, min(MAX_MERCATOR_LAT, lat))
    lat_rad = math.radians(clamped_lat)
    merc_y = (
        1.0 - math.log(math.tan(lat_rad) + (1.0 / math.cos(lat_rad))) / math.pi
    ) / 2.0
    y = math.floor(merc_y * world_px)
    if y < 0:
        y = 0
    elif y >= world_px:
        y = world_px - 1
    return (x, y)


def rasterize_segment_pixels(
    lon1: float,
    lat1: float,
    lon2: float,
    lat2: float,
    z: int = MAX_ZOOM,
    tile_size: int = TILE_SIZE,
) -> list[PixelCoord]:
    """Rasterize a segment into 1-pixel global coordinates without losing tile seams."""
    world_px = (1 << z) * tile_size
    x0, y0 = lonlat_to_world_pixel(lon1, lat1, z=z, tile_size=tile_size)
    x1, y1 = lonlat_to_world_pixel(lon2, lat2, z=z, tile_size=tile_size)

    dx = x1 - x0
    half_world = world_px // 2
    if dx > half_world:
        dx -= world_px
    elif dx < -half_world:
        dx += world_px

    dy = y1 - y0
    steps_x = abs(dx)
    steps_y = abs(dy)
    step_x = 1 if dx >= 0 else -1
    step_y = 1 if dy >= 0 else -1

    pixels: list[PixelCoord] = []
    cur_x = x0
    cur_y = y0
    err = steps_x - steps_y
    target_x = x0 + dx

    while True:
        pixels.append((cur_x % world_px, cur_y))
        if cur_x == target_x and cur_y == y1:
            break
        e2 = 2 * err
        if e2 > -steps_y:
            err -= steps_y
            cur_x += step_x
        if e2 < steps_x:
            err += steps_x
            cur_y += step_y

    return pixels


def extract_trace_lines(segments: object) -> list[list[Point2D]]:
    """Extract sequences of (lon, lat) vertices from shapely geometries or iterables."""
    if segments is None:
        return []

    geoms = getattr(segments, 'geoms', None)
    if geoms is not None:
        lines: list[list[Point2D]] = []
        for geom in geoms:
            coords = getattr(geom, 'coords', None)
            if coords is None:
                continue
            pts = [(float(pt[0]), float(pt[1])) for pt in coords]
            if pts:
                lines.append(pts)
        return lines

    coords = getattr(segments, 'coords', None)
    if coords is not None:
        pts = [(float(pt[0]), float(pt[1])) for pt in coords]
        return [pts] if pts else []

    if isinstance(segments, Sequence) and not isinstance(segments, (str, bytes)):
        lines = []
        for line in segments:
            pts = [(float(pt[0]), float(pt[1])) for pt in line]
            if pts:
                lines.append(pts)
        return lines

    raise TypeError(f'Unsupported trace segments container: {type(segments).__name__}')


def rasterize_lines_unique(
    lines: Iterable[Sequence[Point2D]],
    z: int = MAX_ZOOM,
    tile_size: int = TILE_SIZE,
) -> frozenset[PixelCoord]:
    """Rasterize trace lines into a deduplicated set of global master-zoom pixels."""
    seen: set[PixelCoord] = set()
    for line in lines:
        pts = list(line)
        if not pts:
            continue
        if len(pts) == 1:
            seen.add(
                lonlat_to_world_pixel(pts[0][0], pts[0][1], z=z, tile_size=tile_size)
            )
            continue
        for idx in range(len(pts) - 1):
            p0 = pts[idx]
            p1 = pts[idx + 1]
            seen.update(
                rasterize_segment_pixels(
                    p0[0], p0[1], p1[0], p1[1], z=z, tile_size=tile_size
                )
            )
    return frozenset(seen)


def _png_chunk(chunk_type: bytes, data: bytes) -> bytes:
    crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
    return struct.pack('>I', len(data)) + chunk_type + data + struct.pack('>I', crc)


def encode_png_rgba(width: int, height: int, rgba_bytes: bytes) -> bytes:
    """Encode raw 8-bit RGBA scanlines into a valid PNG image."""
    expected = width * height * 4
    if len(rgba_bytes) != expected:
        raise ValueError(
            f'RGBA buffer length mismatch: expected {expected}, got {len(rgba_bytes)}'
        )

    stride = width * 4
    raw = bytearray((stride + 1) * height)
    dst = 0
    for row in range(height):
        raw[dst] = 0  # filter type 0 (None)
        src = row * stride
        raw[dst + 1 : dst + 1 + stride] = rgba_bytes[src : src + stride]
        dst += stride + 1

    ihdr = struct.pack('>IIBBBBB', width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw), level=6)
    return (
        _PNG_SIGNATURE
        + _png_chunk(b'IHDR', ihdr)
        + _png_chunk(b'IDAT', idat)
        + _png_chunk(b'IEND', b'')
    )


def count_to_alpha(count: int) -> int:
    """Map an overlapping trace hit count to an 8-bit alpha intensity."""
    if count <= 0:
        return 0
    return min(255, _BASE_ALPHA + round(_ALPHA_LOG_STEP * math.log2(count)))


class GpsTileStore:
    """Sparse in-memory incremental GPS unique-trace-count pyramid store.

    Maintains per-pixel unique trace counts at ``max_zoom`` and all overview
    zooms down to ``min_zoom``. Each trace contributes at most +1 per pixel at
    every zoom level (deduplicated after bit-shift downsampling), so a single
    diagonal trace never inflates overview alpha and deletion (-1) remains
    exactly reversible byte-for-byte across all zoom levels.
    """

    def __init__(
        self,
        *,
        min_zoom: int = MIN_ZOOM,
        max_zoom: int = MAX_ZOOM,
        tile_size: int = TILE_SIZE,
    ) -> None:
        if min_zoom < 0 or max_zoom < min_zoom:
            raise ValueError(f'Invalid zoom range: [{min_zoom}, {max_zoom}]')
        self.min_zoom = min_zoom
        self.max_zoom = max_zoom
        self.tile_size = tile_size
        self._tiles: dict[int, dict[TileCoord, dict[int, int]]] = {
            z: {} for z in range(min_zoom, max_zoom + 1)
        }
        self._trace_pixels: dict[int, frozenset[PixelCoord]] = {}
        self._empty_png = encode_png_rgba(
            tile_size, tile_size, bytes(tile_size * tile_size * 4)
        )

    def clear(self) -> None:
        """Reset all indexed traces and cached pixel tiles."""
        for zoom_map in self._tiles.values():
            zoom_map.clear()
        self._trace_pixels.clear()

    def _apply_pixels(self, pixels: frozenset[PixelCoord], delta: int) -> None:
        if not pixels or delta == 0:
            return
        tile_size = self.tile_size
        level_pixels: set[PixelCoord] | frozenset[PixelCoord] = pixels
        for z in range(self.max_zoom, self.min_zoom - 1, -1):
            zoom_map = self._tiles[z]
            for zx, zy in level_pixels:
                tx, lx = divmod(zx, tile_size)
                ty, ly = divmod(zy, tile_size)
                local_idx = ly * tile_size + lx
                tile_key = (tx, ty)

                tile = zoom_map.get(tile_key)
                if tile is None:
                    if delta <= 0:
                        continue
                    tile = {}
                    zoom_map[tile_key] = tile

                new_val = tile.get(local_idx, 0) + delta
                if new_val <= 0:
                    tile.pop(local_idx, None)
                    if not tile:
                        zoom_map.pop(tile_key, None)
                else:
                    tile[local_idx] = new_val
            if z > self.min_zoom:
                level_pixels = {(zx >> 1, zy >> 1) for zx, zy in level_pixels}

    def add_trace(self, trace_id: int, segments: object) -> bool:
        """Index a trace's segments into the tile pyramid. Returns True if non-empty."""
        if trace_id in self._trace_pixels:
            self.remove_trace(trace_id)

        lines = extract_trace_lines(segments)
        pixels = rasterize_lines_unique(
            lines, z=self.max_zoom, tile_size=self.tile_size
        )
        if not pixels:
            return False

        self._trace_pixels[trace_id] = pixels
        self._apply_pixels(pixels, 1)
        return True

    def remove_trace(self, trace_id: int) -> bool:
        """Remove a previously indexed trace from every zoom level."""
        pixels = self._trace_pixels.pop(trace_id, None)
        if pixels is None:
            return False
        self._apply_pixels(pixels, -1)
        return True

    def update_trace_visibility(
        self,
        trace_id: int,
        old_visibility: str,
        new_visibility: str,
        segments: object,
    ) -> None:
        """Update tile membership when a trace changes visibility."""
        was_visible = is_tile_visible(old_visibility)
        now_visible = is_tile_visible(new_visibility)
        if not was_visible and now_visible:
            self.add_trace(trace_id, segments)
        elif was_visible and not now_visible:
            self.remove_trace(trace_id)

    def get_tile_counts(self, z: int, x: int, y: int) -> dict[int, int]:
        """Return a shallow copy of sparse {local_idx: hit_count} for tile z/x/y."""
        validate_tile_coords(z, x, y, min_zoom=self.min_zoom, max_zoom=self.max_zoom)
        tile = self._tiles[z].get((x, y))
        return dict(tile) if tile else {}

    def get_tile_alpha_mask(self, z: int, x: int, y: int) -> bytearray:
        """Return the flat row-major 8-bit alpha mask for tile z/x/y."""
        counts = self.get_tile_counts(z, x, y)
        mask = bytearray(self.tile_size * self.tile_size)
        for local_idx, count in counts.items():
            mask[local_idx] = count_to_alpha(count)
        return mask

    def render_tile(
        self, z: int, x: int, y: int, fmt: str | None = None
    ) -> tuple[bytes, str]:
        """Validate coordinates and render tile z/x/y as (bytes, media_type)."""
        normalized_fmt = validate_tile_coords(
            z, x, y, fmt, min_zoom=self.min_zoom, max_zoom=self.max_zoom
        )
        tile = self._tiles[z].get((x, y))
        if not tile:
            return self._empty_png, f'image/{normalized_fmt}'

        size = self.tile_size
        rgba = bytearray(size * size * 4)
        r, g, b = _DEFAULT_LINE_RGB
        for local_idx, count in tile.items():
            alpha = count_to_alpha(count)
            if alpha <= 0:
                continue
            offset = local_idx * 4
            rgba[offset] = r
            rgba[offset + 1] = g
            rgba[offset + 2] = b
            rgba[offset + 3] = alpha

        return encode_png_rgba(size, size, bytes(rgba)), f'image/{normalized_fmt}'

    def stats(self) -> Mapping[str, int]:
        """Return lightweight diagnostic counts for monitoring and tests."""
        tile_count = sum(len(zmap) for zmap in self._tiles.values())
        pixel_entries = sum(
            len(tile) for zmap in self._tiles.values() for tile in zmap.values()
        )
        return {
            'indexed_traces': len(self._trace_pixels),
            'active_tiles': tile_count,
            'active_pixel_entries': pixel_entries,
        }


_DEFAULT_STORE = GpsTileStore()


class GpsTileService:
    """Application-level facade backed by the default incremental GPS tile store."""

    @staticmethod
    def store() -> GpsTileStore:
        """Return the active GpsTileStore instance."""
        return _DEFAULT_STORE

    @staticmethod
    def index_trace(trace_id: int, visibility: str, segments: object) -> bool:
        """Index a newly persisted trace when its visibility is tile-public."""
        if not is_tile_visible(visibility):
            return False
        return _DEFAULT_STORE.add_trace(trace_id, segments)

    @staticmethod
    def update_trace_visibility(
        trace_id: int,
        old_visibility: str,
        new_visibility: str,
        segments: object,
    ) -> None:
        """Sync the tile store after a trace visibility change commits."""
        _DEFAULT_STORE.update_trace_visibility(
            trace_id, old_visibility, new_visibility, segments
        )

    @staticmethod
    def remove_trace(trace_id: int) -> bool:
        """Remove a deleted trace from the tile store."""
        return _DEFAULT_STORE.remove_trace(trace_id)

    @staticmethod
    def render_tile(
        z: int, x: int, y: int, fmt: str | None = None
    ) -> tuple[bytes, str]:
        """Render a GPS tile at z/x/y in the requested format (default PNG)."""
        return _DEFAULT_STORE.render_tile(z, x, y, fmt)
