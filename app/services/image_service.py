from PIL.Image import DecompressionBombError, DecompressionBombWarning

from app.lib.io.image import Image, ImageDecodeError
from app.lib.standard.feedback import StandardFeedback
from app.lib.storage import AVATAR_STORAGE, BACKGROUND_STORAGE
from app.lib.text.translation import t


class ImageService:
    @staticmethod
    async def upload_avatar(data: bytes):
        """Process upload of a custom avatar image. Returns the avatar id."""
        try:
            data = await Image.normalize_avatar(data)
        except (DecompressionBombError, DecompressionBombWarning) as exc:
            StandardFeedback.raise_error(
                None, t('validation.image_too_many_pixels'), exc=exc
            )
        except ImageDecodeError as exc:
            StandardFeedback.raise_error(
                None, t('validation.unreadable_image'), exc=exc
            )
        return await AVATAR_STORAGE.save(data, '.webp')

    @staticmethod
    async def upload_background(data: bytes):
        """Process upload of a custom background image. Returns the background id."""
        data = await Image.normalize_background(data)
        return await BACKGROUND_STORAGE.save(data, '.webp')
