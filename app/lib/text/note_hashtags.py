"""Convert plain API 0.6 note comments to and from structured hashtag snapshots."""

# app.validators.tags limits each tag value to 255 characters, separators included.
_MAX_HASHTAGS_LENGTH = 255


def _is_hashtag_name(name: str) -> bool:
    # Keep ticket numbers (#123) and Markdown headings (##) in the message.
    # Identifier continuations include non-Latin scripts and combining marks.
    return (
        bool(name)
        and name[0].isalnum()
        and not name.isdecimal()
        and not name.endswith('-')
        and ('_' + name.replace('-', '_')).isidentifier()
    )


def extract_note_hashtags(body: str, /) -> tuple[str, dict[str, str] | None]:
    """
    Extract standalone hashtags for a legacy write or a migration.

    None means no tag update, never a request to clear an existing snapshot.
    Preserve ambiguous tokens (including URLs) whole. If the complete value
    cannot be stored, keep the original comment rather than dropping tags.
    """
    if '#' not in body:
        return body, None

    hashtags: dict[str, None] = {}
    parts: list[str] = []
    start = 0
    cursor = 0
    for token in body.split():
        pos = body.index(token, cursor)
        cursor = pos + len(token)
        if not token.startswith('#'):
            continue

        # Accept both adjacent hashtags and the semicolon-separated tag format.
        names = token[1:].replace(';#', '#').split('#')
        if not all(map(_is_hashtag_name, names)):
            continue
        for name in names:
            hashtags['#' + name] = None

        # Remove only the space adjoining this token. Keep original line breaks
        # and whitespace within the rest of the comment.
        if pos > start and body[pos - 1] == ' ':
            pos -= 1
        elif body.startswith(' ', cursor):
            cursor += 1
        parts.append(body[start:pos])
        start = cursor

    if not hashtags:
        return body, None

    value = ';'.join(hashtags)
    if len(value) > _MAX_HASHTAGS_LENGTH:
        return body, None

    parts.append(body[start:])
    return ''.join(parts), {'hashtags': value}


def append_note_hashtags(body: str, tags: dict[str, str] | None, /) -> str:
    """Render the comment's own snapshot, not the latest state of its note."""
    value = tags.get('hashtags') if tags else None
    if not value:
        return body
    suffix = value.replace(';', ' ')
    # Extraction consumes one ASCII separator. Retain existing spaces on replay.
    if not body or (body[-1].isspace() and body[-1] != ' '):
        return body + suffix
    return f'{body} {suffix}'
