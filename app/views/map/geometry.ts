export type Point2D = {
  readonly x: number
  readonly y: number
}

export type LonLat = readonly [lon: number, lat: number]
export type BoundsTuple = readonly [
  minLon: number,
  minLat: number,
  maxLon: number,
  maxLat: number,
]

const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI
const MAX_MERCATOR_LAT = 85.05112878
const FULL_TURN_DEG = 360
const HALF_TURN_DEG = 180
const MIN_ARC_RAD = 1e-7

const clampValue = (value: number, min: number, max: number) =>
  Math.min(Math.max(value, min), max)

/** Wrap any longitude (including +-360 globe raycast offsets) into [-180, 180) */
export const wrapLon = (lon: number) =>
  ((((lon + HALF_TURN_DEG) % FULL_TURN_DEG) + FULL_TURN_DEG) % FULL_TURN_DEG) -
  HALF_TURN_DEG

/** Clamp latitude to Web Mercator / MapLibre valid range */
export const clampLat = (lat: number) =>
  clampValue(lat, -MAX_MERCATOR_LAT, MAX_MERCATOR_LAT)

/** Shortest signed longitude delta in [-180, 180) from `fromLon` to `toLon` */
export const shortestLongitudeDelta = (fromLon: number, toLon: number) =>
  wrapLon(toLon - fromLon)

/** Unwrap `lon` to the canonical copy within [-180, 180) of `referenceLon` */
export const unwrapLongitudeNear = (lon: number, referenceLon: number) =>
  referenceLon + shortestLongitudeDelta(referenceLon, lon)

/** Normalize a [lon, lat] pair into canonical [-180, 180) x [-85.0511, 85.0511] */
export const normalizeLonLat = ([lon, lat]: LonLat): [number, number] => [
  wrapLon(lon),
  clampLat(lat),
]

const lonLatToUnitVector = (lon: number, lat: number) => {
  const lonRad = lon * DEG_TO_RAD
  const latRad = lat * DEG_TO_RAD
  const cosLat = Math.cos(latRad)
  return [
    cosLat * Math.cos(lonRad),
    cosLat * Math.sin(lonRad),
    Math.sin(latRad),
  ] as const
}

const unitVectorToLonLat = (x: number, y: number, z: number): [number, number] => [
  Math.atan2(y, x) * RAD_TO_DEG,
  Math.atan2(z, Math.hypot(x, y)) * RAD_TO_DEG,
]

/** Spherical great-circle interpolation between two [lon, lat] points at t in [0, 1] */
export const interpolateGreatCircle = (
  start: LonLat,
  end: LonLat,
  t: number,
): [number, number] => {
  const startLon = wrapLon(start[0])
  const startLat = clampLat(start[1])
  const endLon = unwrapLongitudeNear(end[0], startLon)
  const endLat = clampLat(end[1])

  const clampedT = clampValue(t, 0, 1)
  const [x0, y0, z0] = lonLatToUnitVector(startLon, startLat)
  const [x1, y1, z1] = lonLatToUnitVector(endLon, endLat)
  const dot = clampValue(x0 * x1 + y0 * y1 + z0 * z1, -1, 1)
  const omega = Math.acos(dot)

  if (omega < MIN_ARC_RAD) {
    return [
      startLon + (endLon - startLon) * clampedT,
      clampLat(startLat + (endLat - startLat) * clampedT),
    ]
  }

  const sinOmega = Math.sin(omega)
  if (Math.abs(sinOmega) < MIN_ARC_RAD) {
    // Nearly antipodal fallback: linear interpolation along shortest unwrapped delta
    return [
      startLon + (endLon - startLon) * clampedT,
      clampLat(startLat + (endLat - startLat) * clampedT),
    ]
  }

  const w0 = Math.sin((1 - clampedT) * omega) / sinOmega
  const w1 = Math.sin(clampedT * omega) / sinOmega
  const [rawLon, rawLat] = unitVectorToLonLat(
    w0 * x0 + w1 * x1,
    w0 * y0 + w1 * y1,
    w0 * z0 + w1 * z1,
  )
  const refLon = startLon + (endLon - startLon) * clampedT
  return [unwrapLongitudeNear(rawLon, refLon), clampLat(rawLat)]
}

/**
 * Build an unwrapped geodesic polyline between `start` and `end` so 3D globe
 * LineStrings always follow the shortest great-circle arc without +-360 flicker
 * or straight-chord mismatch during ghost-marker hit testing.
 */
export const buildGeodesicSegment = (
  start: LonLat,
  end: LonLat,
  maxStepDeg = 2,
): [number, number][] => {
  const startLon = wrapLon(start[0])
  const startLat = clampLat(start[1])
  const endLon = unwrapLongitudeNear(end[0], startLon)
  const endLat = clampLat(end[1])

  const [x0, y0, z0] = lonLatToUnitVector(startLon, startLat)
  const [x1, y1, z1] = lonLatToUnitVector(endLon, endLat)
  const omegaDeg = Math.acos(clampValue(x0 * x1 + y0 * y1 + z0 * z1, -1, 1)) * RAD_TO_DEG
  const stepCount = Math.max(1, Math.ceil(omegaDeg / Math.max(maxStepDeg, 0.25)))

  if (stepCount <= 1) {
    return [
      [startLon, startLat],
      [endLon, endLat],
    ]
  }

  const coords: [number, number][] = [[startLon, startLat]]
  let prevLon = startLon
  for (let i = 1; i < stepCount; i++) {
    const [lon, lat] = interpolateGreatCircle([startLon, startLat], [endLon, endLat], i / stepCount)
    prevLon = unwrapLongitudeNear(lon, prevLon)
    coords.push([prevLon, lat])
  }
  coords.push([unwrapLongitudeNear(endLon, prevLon), endLat])
  return coords
}

/** Compute true spherical midpoint and nearby tangent points for 3D globe distance labels */
export const geodesicMidpointWithTangent = (start: LonLat, end: LonLat) => {
  const midpoint = normalizeLonLat(interpolateGreatCircle(start, end, 0.5))
  const before = normalizeLonLat(interpolateGreatCircle(start, end, 0.48))
  const after = normalizeLonLat(interpolateGreatCircle(start, end, 0.52))
  return { midpoint, before, after }
}

/** Get the closest point on a 2D screen segment */
export const closestPointOnSegment = (test: Point2D, start: Point2D, end: Point2D) => {
  const dx = end.x - start.x
  const dy = end.y - start.y
  if (dx === 0 && dy === 0) return { x: start.x, y: start.y, t: 0 }

  const t = clampValue(
    ((test.x - start.x) * dx + (test.y - start.y) * dy) / (dx ** 2 + dy ** 2),
    0,
    1,
  )
  return { x: start.x + t * dx, y: start.y + t * dy, t }
}

/** Get the closest point along a projected multi-segment polyline (such as a curved 3D globe arc) */
export const closestPointOnPolyline = (
  test: Point2D,
  screenPoints: readonly Point2D[],
) => {
  const first = screenPoints[0]!
  if (screenPoints.length === 1) {
    const distanceSq = (first.x - test.x) ** 2 + (first.y - test.y) ** 2
    return { x: first.x, y: first.y, distanceSq, segmentIndex: 0, t: 0 }
  }

  let bestX = first.x
  let bestY = first.y
  let bestDistanceSq = Number.POSITIVE_INFINITY
  let bestSegmentIndex = 0
  let bestT = 0

  for (let i = 1; i < screenPoints.length; i++) {
    const hit = closestPointOnSegment(test, screenPoints[i - 1]!, screenPoints[i]!)
    const distanceSq = (hit.x - test.x) ** 2 + (hit.y - test.y) ** 2
    if (distanceSq >= bestDistanceSq) continue
    bestDistanceSq = distanceSq
    bestX = hit.x
    bestY = hit.y
    bestSegmentIndex = i - 1
    bestT = hit.t
  }

  return {
    x: bestX,
    y: bestY,
    distanceSq: bestDistanceSq,
    segmentIndex: bestSegmentIndex,
    t: bestT,
  }
}

/**
 * Convert initial [minLon, minLat, maxLon, maxLat] into unwrapped continuous
 * [westLon, southLat, eastLon, northLat] where westLon <= eastLon and span <= 360.
 * Preserves antimeridian-crossing boxes (where wrapped minLon > maxLon, e.g. 170 -> -170 => 170 -> 190)
 * instead of inverting them into a 340-degree world-wrapping box.
 */
export const canonicalizeInitialSelectionBounds = ([
  rawMinLon,
  rawMinLat,
  rawMaxLon,
  rawMaxLat,
]: BoundsTuple): [number, number, number, number] => {
  const south = clampLat(Math.min(rawMinLat, rawMaxLat))
  const north = clampLat(Math.max(rawMinLat, rawMaxLat))

  const rawSpan = rawMaxLon - rawMinLon
  if (rawSpan >= FULL_TURN_DEG) {
    return [-HALF_TURN_DEG, south, HALF_TURN_DEG, north]
  }

  const west = wrapLon(rawMinLon)
  if (rawSpan >= 0) {
    return [west, south, west + rawSpan, north]
  }

  // Wrapped antimeridian bounds (e.g. minLon = 170, maxLon = -170 => span = +20 deg)
  const wrappedEast = wrapLon(rawMaxLon)
  const positiveSpan =
    (((wrappedEast - west) % FULL_TURN_DEG) + FULL_TURN_DEG) % FULL_TURN_DEG
  return [west, south, west + positiveSpan, north]
}

/**
 * Resolve arbitrary corner bounds [lonA, latA, lonB, latB] (where lonA or lonB may
 * have flipped order when dragging one corner past the other, but neither has +-360 jumps)
 * into ordered [westLon, southLat, eastLon, northLat] with span clamped to [0, 360].
 */
export const resolveSelectionWestEast = ([
  lonA,
  latA,
  lonB,
  latB,
]: BoundsTuple): [number, number, number, number] => {
  const south = clampLat(Math.min(latA, latB))
  const north = clampLat(Math.max(latA, latB))
  const rawWest = Math.min(lonA, lonB)
  const rawEast = Math.max(lonA, lonB)
  const span = Math.min(rawEast - rawWest, FULL_TURN_DEG)
  if (span >= FULL_TURN_DEG) {
    return [-HALF_TURN_DEG, south, HALF_TURN_DEG, north]
  }
  const west = wrapLon(rawWest)
  return [west, south, west + span, north]
}

/** Build outer ring + hole ring(s) for LocationFilterControl without swapping antimeridian boxes */
export const buildSelectionMaskRings = (
  bounds: BoundsTuple,
): [number, number][][] => {
  const [west, south, unwrappedEast, north] = resolveSelectionWestEast(bounds)
  const outerRing: [number, number][] = [
    [-HALF_TURN_DEG, -MAX_MERCATOR_LAT],
    [-HALF_TURN_DEG, MAX_MERCATOR_LAT],
    [HALF_TURN_DEG, MAX_MERCATOR_LAT],
    [HALF_TURN_DEG, -MAX_MERCATOR_LAT],
    [-HALF_TURN_DEG, -MAX_MERCATOR_LAT],
  ]

  const span = unwrappedEast - west
  if (span >= FULL_TURN_DEG) {
    return [
      outerRing,
      [
        [-HALF_TURN_DEG, south],
        [HALF_TURN_DEG, south],
        [HALF_TURN_DEG, north],
        [-HALF_TURN_DEG, north],
        [-HALF_TURN_DEG, south],
      ],
    ]
  }

  const east = unwrappedEast === HALF_TURN_DEG ? HALF_TURN_DEG : wrapLon(unwrappedEast)
  if (west <= east) {
    return [
      outerRing,
      [
        [west, south],
        [east, south],
        [east, north],
        [west, north],
        [west, south],
      ],
    ]
  }

  return [
    outerRing,
    [
      [west, south],
      [HALF_TURN_DEG, south],
      [HALF_TURN_DEG, north],
      [west, north],
      [west, south],
    ],
    [
      [-HALF_TURN_DEG, south],
      [east, south],
      [east, north],
      [-HALF_TURN_DEG, north],
      [-HALF_TURN_DEG, south],
    ],
  ]
}
