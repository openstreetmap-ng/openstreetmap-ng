from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image as PILImage

from app.config import IMAGE_MAX_FRAMES
from app.exceptions import Exceptions
from app.exceptions.api_error import APIError
from app.exceptions.context import exceptions_context
from app.lib.io.image import Image, _Animation, _optimize_quality, _save


@pytest.mark.parametrize(
    ('image_type', 'image_id', 'expected'),
    [
        ('gravatar', 123, '/api/web/img/avatar/gravatar/123'),
        ('custom', '123', '/api/web/img/avatar/custom/123'),
    ],
)
def test_get_avatar_url(image_type, image_id, expected):
    assert Image.get_avatar_url(image_type, image_id) == expected


@pytest.mark.parametrize(
    ('app', 'expected'),
    [
        (False, '/static/img/avatar.webp'),
        (True, '/static/img/app.webp'),
    ],
)
def test_default_avatar_url(app, expected):
    assert Image.get_avatar_url(None, app=app) == expected


async def test_image_fits_at_encoded_size_limit():
    img = PILImage.new('RGB', (32, 32), 'red')
    source = BytesIO()
    img.save(source, format='BMP')
    encoded = _save(img, -1)
    assert source.tell() > len(encoded)

    quality, result = await _optimize_quality(
        img, None, input_size=source.tell(), quality=None, max_file_size=len(encoded)
    )
    assert quality == -1
    assert result == encoded


@pytest.mark.parametrize(
    ('animated', 'hint'),
    [(False, 'smaller dimensions'), (True, 'shorter animation')],
)
async def test_image_still_too_large_after_compression(animated, hint):
    img = PILImage.new('RGB', (8, 8), 'red')
    animation = (
        _Animation([img, PILImage.new('RGB', img.size, 'blue')], [100, 100], 0)
        if animated
        else None
    )
    # No valid WebP can fit in one byte, regardless of the encoder version.
    with exceptions_context(Exceptions()), pytest.raises(APIError) as exc:
        await _optimize_quality(
            img, animation, input_size=1024, quality=None, max_file_size=1
        )
    assert exc.value.status_code == 413
    assert hint in exc.value.detail


@pytest.fixture(scope='module')
def animation():
    return Path('tests/data/animation.gif').read_bytes()


@pytest.mark.extended
async def test_normalize_avatar_preserves_animation(animation: bytes):
    normalized = await Image.normalize_proxy_image(animation)
    result = PILImage.open(BytesIO(normalized[0]))
    assert len(normalized[0]) < len(animation)
    assert result.is_animated  # type: ignore
    assert 1 < result.n_frames <= IMAGE_MAX_FRAMES  # type: ignore
