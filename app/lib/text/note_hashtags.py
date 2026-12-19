"""Reusable note hashtag extraction, formatting, and tag-merging helpers.

Follows the OpenStreetMap ``hashtags`` key convention (semicolon-delimited
tokens, each prefixed with ``#``, e.g. ``#This;#Is;#Example``).  Kept free of
database, FastAPI, Shapely, Cython, and ``re`` dependencies so it can be shared
by controllers, services, formatters, and migration scripts alike.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping

HASHTAGS_TAG_KEY = 'hashtags'
OSM_NG_HASHTAG = '#osm-ng'
# Matches OSM tag value limit (MaxLen(255) in app/validators/tags.py).
MAX_HASHTAG_LENGTH = 255

_PUNCT_NO_LEADING_SPACE = frozenset(',.;:!?)')
_EMAIL_LOCAL_EXTRA = frozenset('.-+')
_URL_PREFIXES = ('https://', 'http://', 'www.', 'mailto:', 'ftp://')


def _is_word_char(ch: str) -> bool:
    return ch.isalnum() or ch == '_'


def _url_prefix_len(text: str, pos: int) -> int:
    if pos > 0 and _is_word_char(text[pos - 1]):
        return 0
    ch = text[pos].lower()
    if ch not in ('h', 'w', 'm', 'f'):
        return 0
    head = text[pos : pos + 8].lower()
    for prefix in _URL_PREFIXES:
        if head.startswith(prefix):
            return len(prefix)
    return 0


def _is_valid_preceding_char(text: str, pos: int) -> bool:
    if pos == 0:
        return True
    prev = text[pos - 1]
    if _is_word_char(prev) or prev in '#&/@':
        return False
    # Skip raw HTML anchor attributes such as href="#section" or href='#top'.
    return not (
        prev in ('"', "'") and pos >= 6 and text[pos - 6 : pos - 1].lower() == 'href='
    )


def _normalize_hashtag(raw: str) -> str | None:
    token = raw.strip()
    if not token:
        return None
    if not token.startswith('#'):
        token = f'#{token}'
    body = token[1:]
    if (
        not body
        or len(token) > MAX_HASHTAG_LENGTH
        or ';' in body
        or any(ch.isspace() for ch in body)
        or not any(ch.isalpha() for ch in body)
    ):
        return None
    return token


def _dedupe_hashtags(hashtags: Iterable[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for raw in hashtags:
        normalized = _normalize_hashtag(raw)
        if normalized is None:
            continue
        key = normalized.casefold()
        if key not in seen:
            seen.add(key)
            result.append(normalized)
    return result


def parse_hashtags(value: str | None) -> list[str]:
    """Parse a semicolon-delimited ``hashtags`` tag value into unique tokens."""
    if not value:
        return []
    return _dedupe_hashtags(value.split(';'))


def serialize_hashtags(hashtags: Iterable[str]) -> str | None:
    """Serialize hashtags into a canonical semicolon-delimited tag value."""
    normalized = _dedupe_hashtags(hashtags)
    if not normalized:
        return None
    return ';'.join(normalized)


def _find_hashtag_spans(text: str) -> list[tuple[int, int, str]]:
    """Scan ``text`` once in O(N) time and return ``(start, end, token)`` spans.

    Skips:
    - URLs (``http://``, ``https://``, ``www.``, ``mailto:``, ``ftp://``)
    - Markdown link destinations (``](...)``)
    - Single-line inline code spans (`` `...` ``)
    - HTML anchor attributes (``href="#..."`` / ``href='#...'``)
    - Email-like tokens (``foo@#bar``, ``#foo@bar.com``, ``#a.b@bar.com``)
    - Word-, ``#``-, ``&``-, ``/``-, or ``@``-attached ``#``
    - Markdown headings (``# Heading``, ``## Heading``)
    - Bare ``#``, numeric-only tokens (``#123``, ``#123-456``), underscore-only
      tokens (``#__``), and tokens longer than ``MAX_HASHTAG_LENGTH``.
    """
    spans: list[tuple[int, int, str]] = []
    n = len(text)
    i = 0
    # Upper bound of the most recent email lookahead that found no '@', keeping
    # total scanning work strictly O(N).
    email_no_at_end = -1

    while i < n:
        ch = text[i]

        # 1. URLs (http://, https://, www., mailto:, ftp://)
        url_len = _url_prefix_len(text, i)
        if url_len:
            i += url_len
            while i < n and not text[i].isspace():
                i += 1
            continue

        # 2. Markdown link destinations: ](target)
        if ch == ']' and i + 1 < n and text[i + 1] == '(':
            j = i + 2
            while j < n and not text[j].isspace() and text[j] != ')':
                j += 1
            if j > i + 2:
                i = j + 1 if j < n and text[j] == ')' else j
                continue

        # 3. Single-line inline code spans: `...`
        if ch == '`':
            line_end = text.find('\n', i + 1)
            if line_end == -1:
                line_end = n
            close_idx = text.find('`', i + 1, line_end)
            if close_idx != -1:
                i = close_idx + 1
                continue
            i += 1
            continue

        # 4. Candidate hashtag starting with '#'
        if ch == '#' and _is_valid_preceding_char(text, i):
            start = i
            j = i + 1
            if j < n and _is_word_char(text[j]):
                has_letter = text[j].isalpha()
                j += 1
                while j < n and (_is_word_char(text[j]) or text[j] == '-'):
                    if not has_letter and text[j].isalpha():
                        has_letter = True
                    j += 1

                # Trim trailing hyphens without losing the token.
                body_end = j
                while body_end > start + 1 and text[body_end - 1] == '-':
                    body_end -= 1

                # Reject email local-parts like #user@example.com or
                # #first.last@example.com (in strictly O(N) total time).
                is_email = False
                if body_end < n and text[body_end] == '@':
                    is_email = True
                    i = body_end + 1
                elif (
                    body_end < n
                    and text[body_end] in _EMAIL_LOCAL_EXTRA
                    and body_end >= email_no_at_end
                ):
                    k = body_end
                    while k < n and (
                        _is_word_char(text[k]) or text[k] in _EMAIL_LOCAL_EXTRA
                    ):
                        k += 1
                    if k < n and text[k] == '@':
                        is_email = True
                        # Skip past the entire email token.
                        while k < n and not text[k].isspace():
                            k += 1
                        i = k
                    else:
                        email_no_at_end = k

                if is_email:
                    continue

                token_len = body_end - start
                if has_letter and 2 <= token_len <= MAX_HASHTAG_LENGTH:
                    spans.append((start, body_end, text[start:body_end]))
                i = body_end
                continue

        i += 1

    return spans


def _tidy_line(line: str) -> str:
    """Collapse horizontal whitespace runs and drop spaces before punctuation."""
    out: list[str] = []
    prev_space = False
    for ch in line:
        if ch in (' ', '\t'):
            prev_space = True
            continue
        if prev_space and out and ch not in _PUNCT_NO_LEADING_SPACE:
            out.append(' ')
        prev_space = False
        out.append(ch)
    return ''.join(out).strip()


def extract_hashtags(text: str) -> tuple[str, list[str]]:
    """Extract hashtags from free text and return ``(cleaned_text, hashtags)``.

    Returns ``(text, [])`` untouched when no valid hashtags are present.
    """
    if not text or '#' not in text:
        return text, []

    spans = _find_hashtag_spans(text)
    if not spans:
        return text, []

    hashtags = _dedupe_hashtags(token for _, _, token in spans)

    # Rebuild text with extracted hashtag spans removed, tracking which lines
    # were touched so intentional blank lines remain intact.
    parts: list[str] = []
    cursor = 0
    for start, end, _ in spans:
        parts.append(text[cursor:start])
        cursor = end
    parts.append(text[cursor:])
    raw_cleaned = ''.join(parts)

    # Normalize CRLF line endings for consistent line-level cleanup.
    orig_lines = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    clean_lines = raw_cleaned.replace('\r\n', '\n').replace('\r', '\n').split('\n')

    output_lines: list[str] = []
    for orig_line, clean_line in zip(orig_lines, clean_lines):
        if clean_line == orig_line:
            output_lines.append(clean_line)
            continue
        tidied = _tidy_line(clean_line)
        if tidied:
            output_lines.append(tidied)

    cleaned = '\n'.join(output_lines).strip()
    return cleaned, hashtags


def append_hashtags_to_text(text: str, hashtags: Iterable[str]) -> str:
    """Append normalized hashtags not already present in ``text``."""
    desired = _dedupe_hashtags(hashtags)
    if not desired:
        return text

    existing_keys = {token.casefold() for _, _, token in _find_hashtag_spans(text)}
    missing = [tag for tag in desired if tag.casefold() not in existing_keys]
    if not missing:
        return text

    suffix = ' '.join(missing)
    base = text.rstrip()
    if not base:
        return suffix
    separator = '\n' if '\n' in base else ' '
    return f'{base}{separator}{suffix}'


def extract_note_tags(
    text: str,
    *,
    default_hashtags: Iterable[str] = (),
) -> tuple[str, dict[str, str] | None]:
    """Extract hashtags from ``text`` and build a note ``tags`` dict if any."""
    cleaned, extracted = extract_hashtags(text)
    combined = _dedupe_hashtags([*extracted, *default_hashtags])
    serialized = serialize_hashtags(combined)
    if serialized is None:
        return text, None
    return cleaned, {HASHTAGS_TAG_KEY: serialized}


def format_comment_text_with_tags(
    body: str,
    tags: Mapping[str, str] | None,
) -> str:
    """Format a note comment body for API 0.6 by appending its hashtags."""
    if not tags:
        return body
    hashtags_value = tags.get(HASHTAGS_TAG_KEY)
    if not hashtags_value:
        return body
    parsed = parse_hashtags(hashtags_value)
    if not parsed:
        return body
    return append_hashtags_to_text(body, parsed)


def _normalize_tags_dict(tags: Mapping[str, str]) -> dict[str, str]:
    normalized: dict[str, str] = {}
    for key, value in tags.items():
        if key == HASHTAGS_TAG_KEY:
            serialized = serialize_hashtags(parse_hashtags(value))
            if serialized is not None:
                normalized[HASHTAGS_TAG_KEY] = serialized
        else:
            normalized[key] = value
    return normalized


def merge_legacy_comment_tags(
    current_tags: Mapping[str, str] | None,
    extracted_hashtags: Iterable[str],
) -> dict[str, str] | None:
    """Merge legacy-extracted hashtags into current note tags.

    Returns ``None`` when no change is needed so plain legacy comments never
    record a spurious tag-change snapshot or resurrect previously removed tags.
    """
    incoming = _dedupe_hashtags(extracted_hashtags)
    if not incoming:
        return None

    base = _normalize_tags_dict(current_tags or {})
    existing = parse_hashtags(base.get(HASHTAGS_TAG_KEY))
    merged = serialize_hashtags([*existing, *incoming])
    if merged is None:
        return None

    updated = dict(base)
    updated[HASHTAGS_TAG_KEY] = merged
    if updated == base:
        return None
    return updated


def apply_comment_tags(
    current_tags: Mapping[str, str] | None,
    explicit_tags: Mapping[str, str] | None,
    *,
    extracted_hashtags: Iterable[str] = (),
) -> tuple[dict[str, str], dict[str, str] | None]:
    """Compute ``(new_note_tags, comment_tags_snapshot)`` for a note comment.

    - When ``explicit_tags`` is provided (structured/web update), it replaces
      the note's tag dictionary (normalizing ``hashtags`` and dropping it if
      empty while keeping unrelated keys).
    - When ``explicit_tags`` is ``None`` (legacy client comment), only newly
      extracted hashtags are merged into ``current_tags``; plain comments leave
      ``current_tags`` untouched and record ``None`` as the comment snapshot.
    """
    base = _normalize_tags_dict(current_tags or {})
    if explicit_tags is not None:
        updated = _normalize_tags_dict(explicit_tags)
        snapshot: dict[str, str] | None = dict(updated) if updated != base else None
        return updated, snapshot

    merged = merge_legacy_comment_tags(base, extracted_hashtags)
    if merged is None:
        return dict(base), None
    return merged, dict(merged)
