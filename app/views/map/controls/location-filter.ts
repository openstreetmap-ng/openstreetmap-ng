import {
  buildSelectionMaskRings,
  canonicalizeInitialSelectionBounds,
  resolveSelectionWestEast,
  unwrapLongitudeNear,
} from "@map/geometry"
import { clampLatitude } from "@utils/coords"
import { createDisposeScope, type DisposeScope } from "@utils/dispose-scope"
import type { Bounds } from "@utils/osm-objects"
import type { Feature, Polygon } from "geojson"
import {
  type GeoJSONSource,
  type IControl,
  LngLatBounds,
  type Map as MaplibreMap,
  Marker,
} from "maplibre-gl"
import { emptyFeatureCollection, type LayerId, layersConfig } from "../layers/layers"

const LAYER_ID: LayerId = "location-filter" as LayerId
layersConfig.set(LAYER_ID, {
  specification: {
    type: "geojson",
    data: emptyFeatureCollection,
  },
  layerTypes: ["fill"],
  layerOptions: {
    paint: {
      "fill-color": "black",
      "fill-opacity": 0.3,
      "fill-outline-color": "transparent",
    },
  },
})

export class LocationFilterControl implements IControl {
  private _scope: DisposeScope | null = null
  private _map!: MaplibreMap
  private _bounds!: Bounds
  private _grabber!: Marker
  private _corners!: Marker[]
  private readonly _onRenderHandlers: (() => void)[] = []

  public addTo(map: MaplibreMap, bounds: LngLatBounds) {
    const scope = createDisposeScope()
    this._scope = scope

    this._map = map
    scope.mapLayerLifecycle(map, LAYER_ID)

    const [[minLon, minLat], [maxLon, maxLat]] = bounds.toArray()
    this._bounds = canonicalizeInitialSelectionBounds([
      minLon,
      minLat,
      maxLon,
      maxLat,
    ])
    const [initMinLon, initMinLat, initMaxLon, initMaxLat] = this._bounds

    this._grabber = new Marker({
      anchor: "top-left",
      element: createGrabberElement(),
      draggable: true,
    })
      .setLngLat([initMinLon, initMaxLat])
      .addTo(map)
    this._grabber.on(
      "drag",
      scope.frame(() => {
        this._processMarkerUpdate(-1)
      }),
    )

    this._corners = []
    for (const [i, x, y] of [
      [0, initMinLon, initMinLat],
      [1, initMinLon, initMaxLat],
      [2, initMaxLon, initMaxLat],
      [3, initMaxLon, initMinLat],
    ] as const) {
      const corner = new Marker({
        anchor: "center",
        element: createCornerElement(),
        draggable: true,
      })
        .setLngLat([x, y])
        .addTo(map)
      corner.on(
        "drag",
        scope.frame(() => {
          this._processMarkerUpdate(i)
        }),
      )
      this._corners.push(corner)
    }

    scope.defer(() => {
      for (const corner of this._corners) corner.remove()
      this._grabber.remove()
    })

    this._render()
    return this
  }

  public remove() {
    this._scope!.dispose()
    this._scope = null
  }

  public getBounds() {
    const [west, south, east, north] = resolveSelectionWestEast(this._bounds)
    return new LngLatBounds([west, south, east, north])
  }

  private _processMarkerUpdate(i: number) {
    let [minLon, minLat, maxLon, maxLat] = this._bounds
    if (i === -1) {
      const lngLat = this._grabber.getLngLat()
      const prevLeft = Math.min(minLon, maxLon)
      const nextLeft = unwrapLongitudeNear(lngLat.lng, prevLeft)

      // Update longitude bounds
      const deltaX = nextLeft - prevLeft
      maxLon += deltaX
      minLon += deltaX

      // Update latitude bounds
      const nextTop = this._map.project(lngLat)
      if (minLat > maxLat) {
        const prevTop = this._map.project([lngLat.lng, minLat])
        const bottom = this._map.project([lngLat.lng, maxLat])
        bottom.y += nextTop.y - prevTop.y
        minLat = lngLat.lat
        maxLat = this._map.unproject(bottom).lat
      } else {
        const prevTop = this._map.project([lngLat.lng, maxLat])
        const bottom = this._map.project([lngLat.lng, minLat])
        bottom.y += nextTop.y - prevTop.y
        minLat = this._map.unproject(bottom).lat
        maxLat = lngLat.lat
      }
    } else if (i === 0) {
      const lngLat = this._corners[0]!.getLngLat()
      minLon = unwrapLongitudeNear(lngLat.lng, minLon)
      minLat = lngLat.lat
    } else if (i === 1) {
      const lngLat = this._corners[1]!.getLngLat()
      minLon = unwrapLongitudeNear(lngLat.lng, minLon)
      maxLat = lngLat.lat
    } else if (i === 2) {
      const lngLat = this._corners[2]!.getLngLat()
      maxLon = unwrapLongitudeNear(lngLat.lng, maxLon)
      maxLat = lngLat.lat
    } else if (i === 3) {
      const lngLat = this._corners[3]!.getLngLat()
      maxLon = unwrapLongitudeNear(lngLat.lng, maxLon)
      minLat = lngLat.lat
    } else {
      console.warn("LocationFilter: Invalid marker index", i)
      return
    }
    minLat = clampLatitude(minLat)
    maxLat = clampLatitude(maxLat)
    this._bounds = [minLon, minLat, maxLon, maxLat]
    this._render(i)
  }

  private _render(i?: number) {
    const source = this._map.getSource<GeoJSONSource>(LAYER_ID)
    if (!source) return
    const [minLon, minLat, maxLon, maxLat] = this._bounds
    if (i !== -1)
      this._grabber.setLngLat([Math.min(minLon, maxLon), Math.max(minLat, maxLat)])
    if (i !== 0) this._corners[0]!.setLngLat([minLon, minLat])
    if (i !== 1) this._corners[1]!.setLngLat([minLon, maxLat])
    if (i !== 2) this._corners[2]!.setLngLat([maxLon, maxLat])
    if (i !== 3) this._corners[3]!.setLngLat([maxLon, minLat])
    source.setData(getMaskData(this._bounds))
    for (const handler of this._onRenderHandlers) handler()
  }

  public addOnRenderHandler(handler: () => void) {
    this._onRenderHandlers.push(handler)
  }

  public onAdd(_: MaplibreMap): HTMLElement {
    // @ts-expect-error
    return
  }

  public onRemove() {
    // Do nothing
  }
}

const createGrabberElement = () => {
  const container = document.createElement("div")
  container.classList.add("location-filter-grabber")
  for (let i = 0; i < 9; i++) {
    const inner = document.createElement("div")
    container.append(inner)
  }
  return container
}

const createCornerElement = () => {
  const container = document.createElement("div")
  container.classList.add("location-filter-corner")
  return container
}

const getMaskData = (bounds: Bounds): Feature<Polygon> => ({
  type: "Feature",
  properties: {},
  geometry: {
    type: "Polygon",
    coordinates: buildSelectionMaskRings(bounds),
  },
})
