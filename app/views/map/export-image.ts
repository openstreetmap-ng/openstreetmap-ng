import { t } from "i18next"
import type {
  GeoJSONSource,
  LngLat,
  LngLatBounds,
  Map as MaplibreMap,
} from "maplibre-gl"
import { boundsIntersect, boundsIntersection } from "./bounds"
import { loadMapImage } from "./image"
import {
  addMapLayer,
  emptyFeatureCollection,
  type LayerId,
  layersConfig,
  removeMapLayer,
} from "./layers/layers"

const LAYER_ID = "export-image" as LayerId
layersConfig.set(LAYER_ID, {
  specification: {
    type: "geojson",
    data: emptyFeatureCollection,
  },
  layerTypes: ["symbol"],
  layerOptions: {
    layout: {
      "icon-image": "marker-blue",
      "icon-size": 41 / 128,
      "icon-padding": 0,
      "icon-anchor": "bottom",
    },
  },
  priority: 200,
})

// https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toBlob#quality
const IMAGE_QUALITY = 0.98

export const exportMapImage = async (
  mimeType: string,
  map: MaplibreMap,
  filterBounds: LngLatBounds | null,
  markerLngLat: LngLat | null,
  attribution: boolean,
) => {
  const mapBounds = map.getBounds()

  // Render marker onto the map
  if (
    markerLngLat &&
    mapBounds.contains(markerLngLat) &&
    (!filterBounds || filterBounds.contains(markerLngLat))
  ) {
    console.debug("ExportImage: Rendering marker")
    const source = map.getSource<GeoJSONSource>(LAYER_ID)!
    await new Promise<void>((resolve) => {
      loadMapImage(map, "marker-blue", () => {
        source.setData({
          type: "Feature",
          properties: {},
          geometry: {
            type: "Point",
            coordinates: [markerLngLat.lng, markerLngLat.lat],
          },
        })
        addMapLayer(map, LAYER_ID)
        void map.once("render", () => {
          let framesDelay = 3
          const tryResolve = () => {
            if (!framesDelay) return resolve()
            framesDelay--
            requestAnimationFrame(tryResolve)
          }
          requestAnimationFrame(tryResolve)
        })
      })
    })
    removeMapLayer(map, LAYER_ID)
    source.setData(emptyFeatureCollection)
  }

  const sourceCanvas = map.getCanvas()
  console.debug(
    "ExportImage: Exporting",
    [sourceCanvas.width, sourceCanvas.height],
    mimeType,
  )
  let exportCanvas = document.createElement("canvas")
  exportCanvas.width = sourceCanvas.width
  exportCanvas.height = sourceCanvas.height
  let ctx = exportCanvas.getContext("2d", { alpha: false })!
  ctx.drawImage(sourceCanvas, 0, 0)

  if (filterBounds) {
    console.debug("ExportImage: Filtering bounds", { mapBounds, filterBounds })
    const trim = getImageTrim(
      map,
      exportCanvas.width,
      exportCanvas.height,
      mapBounds,
      filterBounds,
    )
    if (!trim) return null
    const { top, left, right, bottom } = trim
    const width = exportCanvas.width - left - right
    const height = exportCanvas.height - top - bottom
    // A nonempty geographic overlap can round down to less than one pixel.
    if (width <= 0 || height <= 0) return null
    const trimCanvas = document.createElement("canvas")
    trimCanvas.width = width
    trimCanvas.height = height
    ctx = trimCanvas.getContext("2d", { alpha: false })!
    ctx.drawImage(
      exportCanvas,
      left,
      top,
      trimCanvas.width,
      trimCanvas.height,
      0,
      0,
      trimCanvas.width,
      trimCanvas.height,
    )
    exportCanvas = trimCanvas
  }
  if (attribution) {
    const attributionText = `© ${t("javascripts.map.openstreetmap_contributors")}`
    const fontSize = Math.round(window.devicePixelRatio * 16)

    const ctx = exportCanvas.getContext("2d", { alpha: false })!
    ctx.font = `500 ${fontSize}px sans-serif`
    ctx.textAlign = "left"
    ctx.textBaseline = "top"

    const textMetrics = ctx.measureText(attributionText)
    const textWidth = textMetrics.width
    const textHeight = fontSize * 0.9

    const padding = Math.round(window.devicePixelRatio * 10)
    const xPos = exportCanvas.width - textWidth - padding * 2
    const yPos = exportCanvas.height - textHeight - padding * 2

    ctx.fillStyle = "white"
    ctx.fillRect(xPos, yPos, textWidth + padding * 2, textHeight + padding * 2)
    ctx.fillStyle = "black"
    ctx.fillText(attributionText, xPos + padding, yPos + padding, textWidth)
  }

  // Export the canvas to an image
  return new Promise<Blob>((resolve, reject) => {
    exportCanvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error("Failed to export the map image"))
      },
      mimeType,
      IMAGE_QUALITY,
    )
  })
}

/** Calculate the offsets for trimming the exported image */
const getImageTrim = (
  map: MaplibreMap,
  width: number,
  height: number,
  mapBounds: LngLatBounds,
  filterBounds: LngLatBounds,
) => {
  if (!boundsIntersect(mapBounds, filterBounds)) return null
  filterBounds = boundsIntersection(mapBounds, filterBounds)
  const bottomLeft = map.project(filterBounds.getSouthWest())
  const topRight = map.project(filterBounds.getNorthEast())
  const ratio = window.devicePixelRatio
  return {
    top: Math.ceil(topRight.y * ratio),
    left: Math.ceil(bottomLeft.x * ratio),
    bottom: Math.ceil(height - bottomLeft.y * ratio),
    right: Math.ceil(width - topRight.x * ratio),
  }
}
