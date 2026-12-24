import assert from "node:assert/strict"
import { describe, it } from "node:test"
import {
  buildGeodesicSegment,
  buildSelectionMaskRings,
  canonicalizeInitialSelectionBounds,
  clampLat,
  closestPointOnPolyline,
  closestPointOnSegment,
  geodesicMidpointWithTangent,
  interpolateGreatCircle,
  normalizeLonLat,
  resolveSelectionWestEast,
  shortestLongitudeDelta,
  unwrapLongitudeNear,
  wrapLon,
} from "../../../app/views/map/geometry.ts"

describe("3D Globe longitude wrapping & +-360 offset normalization (#161)", () => {
  it("strips +-360 and +-720 globe raycast offsets into [-180, 180)", () => {
    assert.ok(Math.abs(wrapLon(10) - 10) < 1e-9)
    assert.ok(Math.abs(wrapLon(370) - 10) < 1e-9)
    assert.ok(Math.abs(wrapLon(-350) - 10) < 1e-9)
    assert.ok(Math.abs(wrapLon(-710) - 10) < 1e-9)
    assert.equal(wrapLon(-180), -180)
    assert.equal(wrapLon(180), -180)
  })

  it("unwraps adjacent longitude to shortest arc across antimeridian and +-360 jumps", () => {
    // MapLibre globe bug #5473: second point reported at -350 instead of +10
    assert.ok(Math.abs(unwrapLongitudeNear(-350, 5) - 10) < 1e-9)
    assert.ok(Math.abs(unwrapLongitudeNear(372, 5) - 12) < 1e-9)

    // Antimeridian crossing: 170E to 170W (-170) should unwrap to +190 (+20 deg, not -340 deg)
    assert.ok(Math.abs(unwrapLongitudeNear(-170, 170) - 190) < 1e-9)
    assert.ok(Math.abs(unwrapLongitudeNear(170, -170) - -190) < 1e-9)
    assert.ok(Math.abs(shortestLongitudeDelta(175, -175) - 10) < 1e-9)
  })

  it("normalizes [lon, lat] into canonical bounds", () => {
    const [lon, lat] = normalizeLonLat([-345.5, 90])
    assert.ok(Math.abs(lon - 14.5) < 1e-9)
    assert.equal(lat, clampLat(90))
    assert.ok(lat < 86)
  })
})

describe("Measure Distance geodesic segments, labels & curved ghost-marker snapping (#161)", () => {
  it("never wraps around the Earth when an endpoint carries a +-360 globe offset", () => {
    // Without unwrapping, [5, 20] -> [-350, 22] spanned 355 deg around Earth
    const coords = buildGeodesicSegment([5, 20], [-350, 22], 2)
    assert.ok(coords.length >= 3)
    const first = coords[0]!
    const last = coords.at(-1)!
    assert.ok(Math.abs(first[0] - 5) < 1e-9)
    assert.ok(Math.abs(last[0] - 10) < 1e-9)
    for (let i = 1; i < coords.length; i++) {
      const stepDelta = Math.abs(coords[i]![0] - coords[i - 1]![0])
      assert.ok(stepDelta <= 5, `step ${i} jumped by ${stepDelta} deg`)
    }
  })

  it("produces continuous unwrapped coordinates across the antimeridian (170E -> -170W)", () => {
    const coords = buildGeodesicSegment([170, 10], [-170, 10], 5)
    assert.ok(coords.length >= 4)
    assert.ok(Math.abs(coords[0]![0] - 170) < 1e-9)
    assert.ok(Math.abs(coords.at(-1)![0] - 190) < 1e-9)
    // Great-circle arc in northern hemisphere bows slightly north (> 10 deg) at midpoint
    const mid = interpolateGreatCircle([170, 10], [-170, 10], 0.5)
    assert.ok(mid[1] > 10.1)
  })

  it("computes accurate spherical midpoint and tangent points for 3D globe distance labels", () => {
    const { midpoint, before, after } = geodesicMidpointWithTangent([170, 0], [-170, 0])
    assert.ok(Math.abs(Math.abs(midpoint[0]) - 180) < 1e-6)
    assert.ok(Math.abs(midpoint[1]) < 1e-6)
    // Tangent samples straddle the antimeridian smoothly along the shortest 20-deg arc
    assert.ok(shortestLongitudeDelta(before[0], after[0]) > 0)
    assert.ok(shortestLongitudeDelta(before[0], after[0]) < 2)
  })

  it("snaps ghost markers onto curved projected 3D globe polylines instead of straight chords", () => {
    // Simulate a curved arc projected to screen: (0,0) -> (50, -30) -> (100, 0)
    // Straight chord midpoint would be (50, 0), 30px away from the actual rendered curve at (50, -30)
    const curvedScreenArc = [
      { x: 0, y: 0 },
      { x: 50, y: -30 },
      { x: 100, y: 0 },
    ]
    const pointerNearCurveApex = { x: 50, y: -28 }
    const polyHit = closestPointOnPolyline(pointerNearCurveApex, curvedScreenArc)
    const chordHit = closestPointOnSegment(
      pointerNearCurveApex,
      curvedScreenArc[0]!,
      curvedScreenArc[2]!,
    )

    assert.ok(polyHit.distanceSq <= 4, `expected <=4px^2, got ${polyHit.distanceSq}`)
    const chordDistSq =
      (chordHit.x - pointerNearCurveApex.x) ** 2 +
      (chordHit.y - pointerNearCurveApex.y) ** 2
    assert.ok(chordDistSq > 700, "straight chord misses curved globe line")
  })
})

describe("Area Selection (LocationFilterControl) antimeridian & globe flicker prevention (#161)", () => {
  it("preserves antimeridian-crossing selection boxes instead of inverting into a 340-deg world wrap", () => {
    // Wrapped antimeridian LngLatBounds from MapLibre: minLon=170, maxLon=-170 (20-deg Pacific box)
    const canonical = canonicalizeInitialSelectionBounds([170, -15, -170, 15])
    assert.deepEqual(canonical, [170, -15, 190, 15])

    const rings = buildSelectionMaskRings(canonical)
    // Must split into outer ring + Eastern hole [170..180] + Western hole [-180..-170]
    assert.equal(rings.length, 3)
    assert.deepEqual(rings[1]![0], [170, -15])
    assert.deepEqual(rings[1]![1], [180, -15])
    assert.deepEqual(rings[2]![0], [-180, -15])
    assert.deepEqual(rings[2]![1], [-170, -15])
  })

  it("prevents +-360 corner drag jumps from flickering into a full-world wrap", () => {
    let [minLon, minLat, maxLon, maxLat] = canonicalizeInitialSelectionBounds([10, 40, 30, 55])
    // Simulate MapLibre 3D globe reporting corner 2 at -328 instead of +32 during drag
    const rawGlobeCornerLon = -328
    maxLon = unwrapLongitudeNear(rawGlobeCornerLon, maxLon)
    const resolved = resolveSelectionWestEast([minLon, minLat, maxLon, maxLat])
    assert.ok(Math.abs(resolved[0] - 10) < 1e-9)
    assert.ok(Math.abs(resolved[2] - 32) < 1e-9)

    const rings = buildSelectionMaskRings(resolved)
    assert.equal(rings.length, 2, "normal non-crossing box has 1 outer ring + 1 hole")
    assert.ok(Math.abs(rings[1]![1]![0] - 32) < 1e-9)
  })

  it("handles corner drag crossover (dragging east corner west of west corner) without world-wrapping", () => {
    const crossed = resolveSelectionWestEast([25, 50, 12, 35])
    assert.deepEqual(crossed, [12, 35, 25, 50])
    const rings = buildSelectionMaskRings([25, 50, 12, 35])
    assert.equal(rings.length, 2)
    assert.deepEqual(rings[1]![0], [12, 35])
    assert.deepEqual(rings[1]![2], [25, 50])
  })
})
