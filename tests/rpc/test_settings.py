from io import BytesIO

import pytest
from httpx import AsyncClient
from PIL import Image as PILImage

from app.models.proto.settings_pb2 import (
    UpdateAvatarRequest,
    UpdateDescriptionRequest,
    UpdateSocialsRequest,
)
from app.models.types import DisplayName
from app.queries.user_profile_query import UserProfileQuery
from app.queries.user_query import UserQuery


@pytest.mark.parametrize('pixel_limit', [75, 40])
async def test_avatar_too_many_pixels(
    client: AsyncClient, monkeypatch: pytest.MonkeyPatch, pixel_limit: int
):
    # Exercise both Pillow's warning and error thresholds with a tiny fixture.
    buf = BytesIO()
    PILImage.new('RGB', (10, 10)).save(buf, 'PNG')
    monkeypatch.setattr(PILImage, 'MAX_IMAGE_PIXELS', pixel_limit)
    client.headers['Authorization'] = 'User user1'
    r = await client.post(
        '/rpc/settings.Service/UpdateAvatar',
        headers={'Content-Type': 'application/proto'},
        content=UpdateAvatarRequest(avatar_file=buf.getvalue()).SerializeToString(),
    )
    assert r.status_code == 400, r.text
    assert r.json()['code'] == 'invalid_argument'
    assert 'too many pixels' in r.json()['message']


async def test_unreadable_avatar(client: AsyncClient):
    client.headers['Authorization'] = 'User user1'
    r = await client.post(
        '/rpc/settings.Service/UpdateAvatar',
        headers={'Content-Type': 'application/proto'},
        content=UpdateAvatarRequest(avatar_file=b'not an image').SerializeToString(),
    )
    assert r.status_code == 400, r.text
    assert r.json()['code'] == 'invalid_argument'
    assert "couldn't read" in r.json()['message']


async def test_update_description_roundtrip(client: AsyncClient):
    client.headers['Authorization'] = 'User user1'

    user = await UserQuery.find_by_display_name('user1')  # type: ignore
    assert user is not None
    user_id = user['id']

    # Set description
    r = await client.post(
        '/rpc/settings.Service/UpdateDescription',
        headers={'Content-Type': 'application/proto'},
        content=UpdateDescriptionRequest(description='Hello world').SerializeToString(),
    )
    assert r.is_success, r.text

    profile = await UserProfileQuery.get_by_user_id(user_id)
    assert profile['description'] == 'Hello world'
    assert profile['description_rich_hash'] is not None
    assert profile['description_rich'] == '<p>Hello world</p>\n'  # type: ignore

    # Clear description
    r = await client.post(
        '/rpc/settings.Service/UpdateDescription',
        headers={'Content-Type': 'application/proto'},
        content=UpdateDescriptionRequest(description='').SerializeToString(),
    )
    assert r.is_success, r.text

    profile = await UserProfileQuery.get_by_user_id(user_id)
    assert profile['description'] is None
    assert profile['description_rich_hash'] is None


async def test_update_socials_roundtrip(client: AsyncClient):
    client.headers['Authorization'] = 'User user1'

    user = await UserQuery.find_by_display_name('user1')  # type: ignore
    assert user is not None
    user_id = user['id']

    # Set two socials: one templated (github), one URL (signal, auto-upgrades to https)
    request = UpdateSocialsRequest()
    social = request.socials.add()
    social.service = 'github'
    social.value = 'octocat'
    social = request.socials.add()
    social.service = 'signal'
    social.value = 'http://example.com/group'
    r = await client.post(
        '/rpc/settings.Service/UpdateSocials',
        headers={'Content-Type': 'application/proto'},
        content=request.SerializeToString(),
    )
    assert r.is_success, r.text

    profile = await UserProfileQuery.get_by_user_id(user_id)
    socials = [(s.service, s.value) for s in profile['socials']]
    assert socials == [
        ('github', 'octocat'),
        ('signal', 'https://example.com/group'),
    ]

    # Clear again
    r = await client.post(
        '/rpc/settings.Service/UpdateSocials',
        headers={'Content-Type': 'application/proto'},
        content=UpdateSocialsRequest().SerializeToString(),
    )
    assert r.is_success, r.text

    profile = await UserProfileQuery.get_by_user_id(user_id)
    assert profile['socials'] == []


async def test_update_socials_ignores_unsupported_services(client: AsyncClient):
    client.headers['Authorization'] = 'User user1'

    user = await UserQuery.find_by_display_name(DisplayName('user1'))
    assert user is not None
    user_id = user['id']

    request = UpdateSocialsRequest()
    social = request.socials.add()
    social.service = 'github'
    social.value = 'octocat'
    social = request.socials.add()
    social.service = 'unsupported-service'
    social.value = 'ignored'
    r = await client.post(
        '/rpc/settings.Service/UpdateSocials',
        headers={'Content-Type': 'application/proto'},
        content=request.SerializeToString(),
    )
    assert r.is_success, r.text

    profile = await UserProfileQuery.get_by_user_id(user_id)
    socials = [(s.service, s.value) for s in profile['socials']]
    assert socials == [('github', 'octocat')]
