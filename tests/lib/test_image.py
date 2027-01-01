from contextlib import nullcontext
from io import BytesIO
from pathlib import Path

import pytest
from fastapi import HTTPException
from PIL import Image as PILImage
from PIL import ImageSequence, UnidentifiedImageError

from app.config import AVATAR_MAX_FILE_SIZE, IMAGE_MAX_FRAMES
from app.lib.io.image import Image
from app.lib.text.locale import DEFAULT_LOCALE
from app.lib.text.translation import t, translation_context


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


@pytest.fixture(scope='module')
def bitmap():
    buffer = BytesIO()
    PILImage.new('RGB', (180, 180), 'red').save(buffer, 'BMP')
    return buffer.getvalue()


async def _assert_upload_error(normalize, data: bytes, key: str):
    with translation_context(DEFAULT_LOCALE):
        with pytest.raises(HTTPException) as exc:
            await normalize(data)
        assert exc.value.status_code == 400
        assert exc.value.detail[0]['msg'] == t(key)


@pytest.mark.parametrize(
    'normalize', [Image.normalize_avatar, Image.normalize_background]
)
async def test_unreadable_upload(normalize, bitmap):
    await _assert_upload_error(normalize, b'not an image', 'validation.invalid_image')
    # The header still opens, but the last row fails when Pillow loads the pixels.
    await _assert_upload_error(normalize, bitmap[:-4], 'validation.invalid_image')


@pytest.mark.parametrize('limit', [20_000, 10_000])  # Pillow warning and error
async def test_upload_pixel_limit(bitmap, monkeypatch, limit):
    monkeypatch.setattr(PILImage, 'MAX_IMAGE_PIXELS', limit)
    await _assert_upload_error(
        Image.normalize_avatar, bitmap, 'validation.image_too_large'
    )


async def test_unreadable_animation_frame(monkeypatch):
    buffer = BytesIO()
    PILImage.new('RGB', (2, 2)).save(
        buffer, 'GIF', append_images=[PILImage.new('RGB', (2, 2), 'red')]
    )

    def broken_frames(img):
        yield img
        raise OSError('Cannot decode the next frame')

    monkeypatch.setattr(ImageSequence, 'Iterator', broken_frames)
    await _assert_upload_error(
        Image.normalize_background, buffer.getvalue(), 'validation.invalid_image'
    )


async def test_avatar_size_limit_applies_to_output(bitmap, monkeypatch):
    monkeypatch.setattr('app.lib.io.image._get_pipeline', nullcontext)
    assert len(bitmap) > AVATAR_MAX_FILE_SIZE
    normalized = await Image.normalize_avatar(bitmap)
    assert len(normalized) <= AVATAR_MAX_FILE_SIZE
    assert PILImage.open(BytesIO(normalized)).format == 'WEBP'


async def test_proxy_keeps_decoder_error():
    with pytest.raises(UnidentifiedImageError):
        await Image.normalize_proxy_image(b'not an image')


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
