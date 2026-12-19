from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from typing import Annotated

import cython
import re2
from annotated_types import MaxLen, MinLen
from pydantic import AfterValidator, TypeAdapter
from sizestr import sizestr

from app.config import PYDANTIC_CONFIG, TAGS_KEY_MAX_LENGTH, TAGS_LIMIT, TAGS_MAX_SIZE
from app.validators.unicode import UnicodeValidator
from app.validators.xml import XMLSafeValidator

TAGS_VALUE_MAX_LENGTH = 255

# XML/1.0 disallowed characters (matches app.validators.xml)
_BAD_XML_RE = re2.compile(r'[\x00-\x08\x0B-\x0C\x0E-\x1F\x7F\x{FFFE}\x{FFFF}]')


@dataclass(frozen=True)
class TagDiff:
    added: dict[str, str]
    modified: dict[str, tuple[str, str]]
    deleted: dict[str, str]

    @property
    def has_changes(self) -> bool:
        return bool(self.added or self.modified or self.deleted)


def _validate_tags(
    v: dict[str, str],
    *,
    TAGS_LIMIT: cython.size_t = TAGS_LIMIT,
    TAGS_MAX_SIZE: cython.size_t = TAGS_MAX_SIZE,
    TAGS_MAX_LEN_SAFE_SIZE: cython.size_t = (
        TAGS_MAX_SIZE // (TAGS_KEY_MAX_LENGTH + TAGS_VALUE_MAX_LENGTH)
    ),
):
    num_tags: cython.size_t = len(v)

    if num_tags > TAGS_LIMIT:
        raise ValueError(f'Cannot have more than {TAGS_LIMIT} tags')

    if num_tags > TAGS_MAX_LEN_SAFE_SIZE:
        size: cython.size_t = 0
        for key, value in v.items():
            size += len(key) + len(value)
            if size > TAGS_MAX_SIZE:
                raise ValueError(f'Tags size cannot exceed {sizestr(TAGS_MAX_SIZE)}')

    return v


def _normalize_text_field(text: str, *, label: str, line_no: int) -> str:
    normalized = unicodedata.normalize('NFC', text)
    if _BAD_XML_RE.search(normalized):
        raise ValueError(f'Line {line_no}: {label} contains invalid XML characters')
    return normalized.strip()


def format_tags_as_lines(tags: dict[str, str]) -> str:
    """Format a tag mapping as sorted ``key=value`` lines."""
    return '\n'.join(f'{key}={tags[key]}' for key in sorted(tags))


def parse_tag_lines(
    raw_text: str,
    *,
    tags_limit: int = TAGS_LIMIT,
    tags_max_size: int = TAGS_MAX_SIZE,
    key_max_length: int = TAGS_KEY_MAX_LENGTH,
    value_max_length: int = TAGS_VALUE_MAX_LENGTH,
) -> dict[str, str]:
    """Parse and validate direct-edit ``key=value`` lines into a tag dictionary."""
    normalized_text = raw_text.replace('\r\n', '\n').replace('\r', '\n')
    parsed: dict[str, str] = {}
    total_size = 0

    for line_no, raw_line in enumerate(normalized_text.split('\n'), start=1):
        if _BAD_XML_RE.search(raw_line):
            raise ValueError(f'Line {line_no}: contains invalid XML characters')
        if not raw_line.strip():
            continue

        raw_key, sep, raw_value = raw_line.partition('=')
        if not sep:
            raise ValueError(f'Line {line_no}: expected key=value')

        key = _normalize_text_field(raw_key, label='tag key', line_no=line_no)
        value = _normalize_text_field(raw_value, label='tag value', line_no=line_no)

        if not key:
            raise ValueError(f'Line {line_no}: tag key cannot be empty')
        if len(key) > key_max_length:
            raise ValueError(
                f'Line {line_no}: tag key exceeds {key_max_length} characters'
            )
        if not value:
            raise ValueError(f"Line {line_no}: tag value for '{key}' cannot be empty")
        if len(value) > value_max_length:
            raise ValueError(
                f"Line {line_no}: tag value for '{key}' exceeds"
                f' {value_max_length} characters'
            )
        if key in parsed:
            raise ValueError(f"Line {line_no}: duplicate tag key '{key}'")

        parsed[key] = value
        if len(parsed) > tags_limit:
            raise ValueError(f'Cannot have more than {tags_limit} tags')

        total_size += len(key) + len(value)
        if total_size > tags_max_size:
            raise ValueError(f'Tags size cannot exceed {sizestr(tags_max_size)}')

    return parsed


def compute_tag_diff(old_tags: dict[str, str], new_tags: dict[str, str]) -> TagDiff:
    """Compute added, modified, and deleted entries between two tag dicts."""
    added: dict[str, str] = {}
    modified: dict[str, tuple[str, str]] = {}

    for key, value in new_tags.items():
        if key not in old_tags:
            added[key] = value
        elif old_tags[key] != value:
            modified[key] = (old_tags[key], value)

    deleted = {
        key: old_value for key, old_value in old_tags.items() if key not in new_tags
    }

    return TagDiff(added=added, modified=modified, deleted=deleted)


def validate_tag_edit_submission(
    old_tags: dict[str, str],
    raw_tags_text: str,
    comment: str,
    *,
    comment_max_length: int = 255,
    tags_limit: int = TAGS_LIMIT,
    tags_max_size: int = TAGS_MAX_SIZE,
    key_max_length: int = TAGS_KEY_MAX_LENGTH,
    value_max_length: int = TAGS_VALUE_MAX_LENGTH,
) -> tuple[dict[str, str], TagDiff]:
    """Validate a direct tag edit form submission and reject no-op updates."""
    normalized_comment = unicodedata.normalize('NFC', comment)
    if _BAD_XML_RE.search(normalized_comment):
        raise ValueError('Changeset comment contains invalid XML characters')
    clean_comment = normalized_comment.strip()
    if not clean_comment:
        raise ValueError('Changeset comment is required')
    if len(clean_comment) > comment_max_length:
        raise ValueError(
            f'Changeset comment cannot exceed {comment_max_length} characters'
        )

    new_tags = parse_tag_lines(
        raw_tags_text,
        tags_limit=tags_limit,
        tags_max_size=tags_max_size,
        key_max_length=key_max_length,
        value_max_length=value_max_length,
    )
    diff = compute_tag_diff(old_tags, new_tags)
    if not diff.has_changes:
        raise ValueError('No tag changes to submit')

    return new_tags, diff


TagsValidating = Annotated[
    dict[
        Annotated[
            str,
            UnicodeValidator,
            MinLen(1),
            MaxLen(TAGS_KEY_MAX_LENGTH),
            XMLSafeValidator,
        ],
        Annotated[
            str,
            UnicodeValidator,
            MinLen(1),
            MaxLen(TAGS_VALUE_MAX_LENGTH),
            XMLSafeValidator,
        ],
    ],
    AfterValidator(_validate_tags),
]

# TODO: check use
TagsValidator = TypeAdapter(TagsValidating, config=PYDANTIC_CONFIG)
