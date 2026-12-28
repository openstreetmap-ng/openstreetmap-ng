import math

import pytest
from shapely import MultiPolygon, Point, Polygon, box

from app.lib.geo.distance import (
    degrees_to_meters,
    haversine_distance,
    meters_to_degrees,
    meters_to_radians,
    radians_to_meters,
)
from app.lib.geo.parse import parse_bbox, try_parse_point

_EARTH_RADIUS_METERS = 6371000


@pytest.mark.parametrize(
    ('meters', 'radians'),
    [
        (0, 0),
        (_EARTH_RADIUS_METERS, 1),
        (_EARTH_RADIUS_METERS * math.pi, math.pi),
    ],
)
def test_meters_radians(meters, radians):
    assert math.isclose(meters_to_radians(meters), radians, rel_tol=1e-9)
    assert math.isclose(radians_to_meters(radians), meters, rel_tol=1e-9)


@pytest.mark.parametrize(
    ('meters', 'degrees'),
    [
        (0, 0),
        (_EARTH_RADIUS_METERS, 57.29577951308232),
    ],
)
def test_meters_degrees(meters, degrees):
    assert math.isclose(meters_to_degrees(meters), degrees, rel_tol=1e-9)
    assert math.isclose(degrees_to_meters(degrees), meters, rel_tol=1e-9)


@pytest.mark.parametrize(
    ('p1', 'p2', 'expected_meters'),
    [
        (Point(0, 0), Point(0, 0), 0),
        (Point(0, 0), Point(0, 1), 111194.92664455873),  # about 111 km
        (Point(0, 0), Point(1, 0), 111194.92664455873),  # about 111 km
    ],
)
def test_haversine_distance(p1, p2, expected_meters):
    assert math.isclose(haversine_distance(p1, p2), expected_meters, rel_tol=1e-9)


def test_haversine_distance_antipodes():
    distance = haversine_distance(Point(0, 2.5), Point(180, -2.5))
    assert math.isclose(distance, math.pi * _EARTH_RADIUS_METERS, abs_tol=0.25)


@pytest.mark.parametrize(
    ('s', 'expected'),
    [
        # Simple
        ('-1,-2,3.3,4.4', box(-1, -2, 3.3, 4.4)),
        # Zero-sized
        ('0,0,0,0', box(0, 0, 0, 0)),
        # Wrap around
        ('-560,20,-550,30', box(160, 20, 170, 30)),
        # Whole world
        ('100,20,900,30', box(-180, 20, 180, 30)),
        # Meridian
        (
            '175,10,195,20',
            MultiPolygon((box(175, 10, 180, 20), box(-180, 10, -165, 20))),
        ),
        # Normalize latitude
        ('1,-95,3,4', box(1, -90, 3, 4)),
    ],
)
def test_parse_bbox(s: str, expected: Polygon | MultiPolygon):
    assert parse_bbox(s).equals_exact(expected, 0.1**7 / 2)


@pytest.mark.parametrize(
    'bbox',
    [
        '1,2,3',
        '1,2,3,4,5',
        '3,2,1,4',
        '1,4,3,2',
        '190,2,3,4',
        '1,95,3,4',
        'a,b,c,d',
    ],
)
def test_parse_bbox_invalid(bbox):
    with pytest.raises(Exception):
        parse_bbox(bbox)


@pytest.mark.parametrize(
    ('lat_lon', 'expected'),
    [
        ('1,2', Point(2, 1)),
        ('1 2', Point(2, 1)),
        ('1, 2', Point(2, 1)),
        ('1 , 2', Point(2, 1)),
        ('1,2,3', None),
        ('1,2,3,4', None),
        ('1', None),
        ('-,-', None),
        ('-180,-180', None),
    ],
)
def test_try_parse_point(lat_lon, expected):
    assert try_parse_point(lat_lon) == expected
