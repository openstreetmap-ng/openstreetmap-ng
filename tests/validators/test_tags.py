from __future__ import annotations

import pytest

from app.config import TAGS_KEY_MAX_LENGTH, TAGS_LIMIT, TAGS_MAX_SIZE
from app.validators.tags import (
    TAGS_VALUE_MAX_LENGTH,
    TagsValidator,
    compute_tag_diff,
    format_tags_as_lines,
    parse_tag_lines,
    validate_tag_edit_submission,
)


@pytest.mark.parametrize(
    ('tags', 'valid'),
    [
        ({}, True),
        ({'k': 'v'}, True),
        ({'safe_key': 'safe_value'}, True),
        ({'key-with.special_chars': 'value-with.special_chars'}, True),
        # Count limit
        # Exact limit of tags
        ({f'key{i}': 'value' for i in range(TAGS_LIMIT)}, True),
        # Exceeds tags count
        ({f'key{i}': 'value' for i in range(TAGS_LIMIT + 1)}, False),
        # Key length
        ({'': 'value'}, False),  # Empty key
        ({('k' * TAGS_KEY_MAX_LENGTH): 'value'}, True),  # Maximum key length
        ({('k' * (TAGS_KEY_MAX_LENGTH + 1)): 'value'}, False),  # Key too long
        # Value length
        ({'key': ''}, False),  # Empty value
        ({'key': 'v' * 255}, True),  # Maximum value length
        ({'key': 'v' * 256}, False),  # Value too long
        # Invalid XML characters in key
        ({f'key_with_null_char{chr(0)}': 'value'}, False),
        ({f'key_with_control_char{chr(1)}': 'value'}, False),
        ({f'key_with_bad_xml{chr(0x0B)}': 'value'}, False),
        # Invalid XML characters in value
        ({'key': f'value_with_null_char{chr(0)}'}, False),
        ({'key': f'value_with_control_char{chr(1)}'}, False),
        ({'key': f'value_with_bad_xml{chr(0x0B)}'}, False),
    ],
)
def test_tags_validation(tags, valid):
    try:
        validated = TagsValidator.validate_python(tags)
        assert valid
        assert validated == tags
    except Exception:
        assert not valid


def test_format_tags_as_lines_sorted():
    tags = {'name': 'Cafe', 'amenity': 'cafe', 'website': 'https://a.test?x=1'}
    assert format_tags_as_lines(tags) == (
        'amenity=cafe\nname=Cafe\nwebsite=https://a.test?x=1'
    )


@pytest.mark.parametrize(
    ('raw_text', 'expected'),
    [
        ('', {}),
        ('   \n\t\n', {}),
        ('amenity=cafe\r\nname=Test\r\n', {'amenity': 'cafe', 'name': 'Test'}),
        (
            'website=https://example.org/?a=1&b=2',
            {'website': 'https://example.org/?a=1&b=2'},
        ),
        ('  key  =  value  ', {'key': 'value'}),
    ],
)
def test_parse_tag_lines_valid(raw_text, expected):
    assert parse_tag_lines(raw_text) == expected


@pytest.mark.parametrize(
    'raw_text',
    [
        'missing_equals',
        '=value',
        'key=',
        'dup=1\ndup=2',
        f'{"k" * (TAGS_KEY_MAX_LENGTH + 1)}=v',
        f'k={"v" * (TAGS_VALUE_MAX_LENGTH + 1)}',
        '\n'.join(f'k{i}=v' for i in range(TAGS_LIMIT + 1)),
        '\n'.join(f'k{i}={"v" * 200}' for i in range((TAGS_MAX_SIZE // 200) + 2)),
        f'bad{chr(0)}=value',
        f'key=bad{chr(0x0B)}',
    ],
)
def test_parse_tag_lines_invalid(raw_text):
    with pytest.raises(ValueError):
        parse_tag_lines(raw_text)


def test_compute_tag_diff():
    old_tags = {'a': '1', 'b': '2', 'c': '3'}
    new_tags = {'a': '1', 'b': 'two', 'd': '4'}
    diff = compute_tag_diff(old_tags, new_tags)
    assert diff.has_changes
    assert diff.added == {'d': '4'}
    assert diff.modified == {'b': ('2', 'two')}
    assert diff.deleted == {'c': '3'}


def test_validate_tag_edit_submission():
    old_tags = {'amenity': 'cafe'}
    new_tags, diff = validate_tag_edit_submission(
        old_tags, 'amenity=cafe\nname=Roastery', 'Add shop name'
    )
    assert new_tags == {'amenity': 'cafe', 'name': 'Roastery'}
    assert diff.added == {'name': 'Roastery'}

    with pytest.raises(ValueError, match='comment is required'):
        validate_tag_edit_submission(old_tags, 'amenity=bar', '   ')

    with pytest.raises(ValueError, match='No tag changes'):
        validate_tag_edit_submission(old_tags, 'amenity=cafe', 'Unchanged edit')
