"""Rasterize independent projected edges into one transparent XYZ tile."""

from collections.abc import Iterable
from io import BytesIO
from math import floor

from PIL import Image

TILE_SIZE = 256
MAX_ZOOM = 20
Block = tuple[int, list[list[float]]]


def _draw(mask: bytearray, x0: int, y0: int, x1: int, y1: int) -> None:
    """Sample the full line at just this tile's major-axis coordinates."""
    if (
        max(x0, x1) < 0
        or max(y0, y1) < 0
        or min(x0, x1) >= TILE_SIZE
        or min(y0, y1) >= TILE_SIZE
    ):
        return
    if (x0, y0) == (x1, y1):
        mask[y0 * TILE_SIZE + x0] = 255
        return

    steep = abs(y1 - y0) > abs(x1 - x0)
    if steep:
        x0, y0, x1, y1 = y0, x0, y1, x1
    if x1 < x0:
        x0, y0, x1, y1 = x1, y1, x0, y0

    # Round to nearest pixel with a fixed tie rule in both directions.
    # Never walk the part outside the tile or re-round clipped endpoints.
    dx, dy = x1 - x0, y1 - y0
    for x in range(max(0, x0), min(TILE_SIZE, x1 + 1)):
        y = y0 + (2 * (x - x0) * dy + dx) // (2 * dx)
        if 0 <= y < TILE_SIZE:
            index = x * TILE_SIZE + y if steep else y * TILE_SIZE + x
            mask[index] = 255


class GPSRaster:
    """Accumulate one tile in fixed space across database cursor batches."""

    def __init__(self, z: int, x: int, y: int):
        self.world = TILE_SIZE << z
        self.left = x * TILE_SIZE
        self.top = y * TILE_SIZE
        self.mask = bytearray(TILE_SIZE * TILE_SIZE)

    def draw(self, blocks: Iterable[Block]) -> None:
        world = self.world
        for shift, edges in blocks:
            left = self.left - shift * world
            for x0, y0, x1, y1 in edges:
                _draw(
                    self.mask,
                    floor(x0 * world) - left,
                    min(world - 1, floor(y0 * world)) - self.top,
                    floor(x1 * world) - left,
                    min(world - 1, floor(y1 * world)) - self.top,
                )

    def png(self) -> bytes:
        size = (TILE_SIZE, TILE_SIZE)
        image = Image.new('RGBA', size, (188, 30, 157, 0))
        image.putalpha(Image.frombytes('L', size, bytes(self.mask)))
        output = BytesIO()
        image.save(output, format='PNG')
        return output.getvalue()
