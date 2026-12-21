from app.lib.text.note_hashtags import append_note_hashtags, extract_note_hashtags


def test_extract_order_and_deduplication():
    body = 'Check #osm-ng both #bridge#survey sides #bridge #OSM-ng'
    assert extract_note_hashtags(body) == (
        'Check both sides',
        {'hashtags': '#osm-ng;#bridge;#survey;#OSM-ng'},
    )


def test_only_hashtags():
    assert extract_note_hashtags('#This;#Is;#Example') == (
        '',
        {'hashtags': '#This;#Is;#Example'},
    )
    assert extract_note_hashtags('#one #two #one') == (
        '',
        {'hashtags': '#one;#two'},
    )


def test_preserve_non_tags():
    for body in (
        '',
        '  No tags  ',
        '## Heading #123 # C#',
        'https://osm.org/#map=12/51/0 foo#bar [link](#section)',
        '#bad/part #ok# #-- #one##two #-leading #trailing- #a;b',
    ):
        assert extract_note_hashtags(body) == (body, None)


def test_preserve_comment_formatting():
    assert extract_note_hashtags('#survey Near  tree\r\nLeft #road side') == (
        'Near  tree\r\nLeft side',
        {'hashtags': '#survey;#road'},
    )


def test_tag_length_in_characters_including_hashes_and_separator():
    first = '#' + '路' * 251
    body = f'Check {first} #a'
    assert extract_note_hashtags(body) == ('Check', {'hashtags': first + ';#a'})
    assert extract_note_hashtags(body + 'b') == (body + 'b', None)
    assert extract_note_hashtags(f'{body} #a') == extract_note_hashtags(body)


def test_unset_and_unrelated_snapshot():
    for tags in (None, {}, {'source': 'field'}):
        assert append_note_hashtags('Comment', tags) == 'Comment'


def test_render_snapshot_without_mutating_it():
    tags = {'source': 'field', 'hashtags': '#bus;#route'}
    assert append_note_hashtags('', tags) == '#bus #route'
    assert append_note_hashtags('Stop', tags) == 'Stop #bus #route'
    assert append_note_hashtags('Stop\n', tags) == 'Stop\n#bus #route'
    assert tags == {'source': 'field', 'hashtags': '#bus;#route'}


def test_repeat_legacy_roundtrip_is_stable():
    for body in (
        'Please check #公車 #cafe\u0301 #село #حي #भारत #survey_2',
        '#osm-ng#missing Street #survey',
        'See https://osm.org/#map=13/0/0 #road;#survey',
        '#a #b#c',
        'No tag here',
    ):
        result = extract_note_hashtags(body)
        assert extract_note_hashtags(append_note_hashtags(*result)) == result


def test_non_ascii_spelling_is_not_rewritten():
    text = '#公車 #cafe\u0301 #भारत'
    assert extract_note_hashtags(text) == (
        '',
        {'hashtags': '#公車;#cafe\u0301;#भारत'},
    )


def test_preserve_trailing_spaces_when_replaying_snapshot():
    body = 'Map  '
    tags = {'hashtags': '#osm-ng'}
    assert extract_note_hashtags(append_note_hashtags(body, tags)) == (body, tags)
