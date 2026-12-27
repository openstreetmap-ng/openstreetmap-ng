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
    const { top, left, bottom, right } = getImageTrim(
      map,
      exportCanvas.width,
      exportCanvas.height,
      mapBounds,
      filterBounds,
    )
    const trimCanvas = document.createElement("canvas")
    trimCanvas.width = exportCanvas.width - (left + right)
    trimCanvas.height = exportCanvas.height - (top + bottom)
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

    const padding = Math.round(window.devicePixelRatio * 10)
    const lineHeight = fontSize * 1.2
    const lines = [attributionText]
    let textWidth = ctx.measureText(attributionText).width
    const textHeight = fontSize * 0.9

    // On narrow crops, prefer a balanced second line over shrinking the text.
    if (
      textWidth + 2 * padding > exportCanvas.width &&
      textHeight + lineHeight + 2 * padding <= exportCanvas.height
    ) {
      for (const match of attributionText.matchAll(/ /g)) {
        if (match.index === 1) continue // Keep the copyright sign with the first word.
        const first = attributionText.slice(0, match.index)
        const second = attributionText.slice(match.index + 1)
        const width = Math.max(
          ctx.measureText(first).width,
          ctx.measureText(second).width,
        )
        if (width < textWidth) {
          textWidth = width
          lines[0] = first
          lines[1] = second
        }
      }
    }

    // A single long word or a very short crop can still overflow.
    const boxWidth = textWidth + padding * 2
    const boxHeight = textHeight + (lines.length - 1) * lineHeight + padding * 2
    const scale = Math.min(
      1,
      exportCanvas.width / boxWidth,
      exportCanvas.height / boxHeight,
    )
    ctx.scale(scale, scale)
    const xPos = exportCanvas.width / scale - boxWidth
    // Keep at least a fifth of the map visible on very shallow crops.
    // Trim the vertical padding evenly without shrinking the text again.
    const maxHeight =
      (0.8 * exportCanvas.width * exportCanvas.height) / (boxWidth * scale * scale)
    const height = Math.min(boxHeight, maxHeight)
    const yPadding = padding - (boxHeight - height) / 2
    const yPos = exportCanvas.height / scale - height

    ctx.fillStyle = "white"
    ctx.fillRect(xPos, yPos, boxWidth, height)
    ctx.fillStyle = "black"
    for (const [i, line] of lines.entries()) {
      ctx.fillText(line, xPos + padding, yPos + yPadding + i * lineHeight, textWidth)
    }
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
  if (!boundsIntersect(mapBounds, filterBounds)) {
    return { top: 0, left: 0, bottom: 0, right: 0 }
  }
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
