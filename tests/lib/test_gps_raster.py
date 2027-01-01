from io import BytesIO

import pytest
from PIL import Image

from app.lib.geo.gps_raster import GPSRaster


@pytest.mark.parametrize(
    ('a', 'b'),
    [
        ((254, 255), (258, 257)),
        ((255, 254), (257, 258)),
        ((254, 257), (258, 255)),
        ((256, 256), (256, 256)),
    ],
)
def test_raster_direction_and_tile_seams(a: tuple[int, int], b: tuple[int, int]):
    # Assemble four independent tiles into one zoom-1 world.
    def coverage(start: tuple[int, int], end: tuple[int, int]):
        edge = [v / 512 for v in (*start, *end)]
        pixels = set()
        for x in range(2):
            for y in range(2):
                raster = GPSRaster(1, x, y)
                raster.draw([(0, [edge])])
                pixels.update(
                    (256 * x + i % 256, 256 * y + i // 256)
                    for i, alpha in enumerate(raster.mask)
                    if alpha
                )
        return pixels

    pixels = coverage(a, b)
    assert pixels == coverage(b, a)
    assert a in pixels and b in pixels
    assert len(pixels) == 1 + max(abs(a[0] - b[0]), abs(a[1] - b[1]))


def test_disjoint_edges_do_not_gain_a_connector():
    raster = GPSRaster(0, 0, 0)
    raster.draw([(0, [[0.0, 0.5, 0.25, 0.5], [0.75, 0.5, 0.99, 0.5]])])
    with Image.open(BytesIO(raster.png())) as image:
        assert image.mode == 'RGBA'
        assert image.size == (256, 256)
        alpha = image.getchannel('A')
        assert alpha.getpixel((64, 128)) == 255
        assert alpha.getpixel((128, 128)) == 0
        assert alpha.getpixel((192, 128)) == 255


def test_long_edge_only_samples_the_requested_tile():
    # At z20 this crosses over 130 million world pixels.
    raster = GPSRaster(20, 1 << 19, 1 << 19)
    raster.draw([(0, [[0.25, 0.5, 0.75, 0.5]])])
    assert raster.mask[:256] == bytes([255]) * 256
    assert not any(raster.mask[256:])


def test_high_zoom_diagonal_keeps_integer_precision():
    raster = GPSRaster(20, 1 << 19, 1 << 19)
    raster.draw([(0, [[0.25, 0.25, 0.75, 0.75]])])
    assert raster.mask.count(255) == 256
    assert all(raster.mask[i * 257] for i in range(256))


def test_last_row_is_clamped_at_the_south_pole():
    raster = GPSRaster(1, 0, 1)
    raster.draw([(0, [[0.25, 1.0, 0.25, 1.0]])])
    assert raster.mask[255 * 256 + 128] == 255
    assert raster.mask.count(255) == 1
