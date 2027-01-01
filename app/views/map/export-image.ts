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
  const vectorFormat = mimeType === "image/svg+xml" || mimeType === "application/pdf"
  const attributionText = `© ${t("javascripts.map.openstreetmap_contributors")}`

  // Vector containers carry the attribution as real text instead of pixels.
  if (attribution && !vectorFormat) {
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

  const vectorAttribution = attribution ? attributionText : null

  if (mimeType === "image/svg+xml") {
    const png = await canvasToBlob(exportCanvas, "image/png")
    const svg = encodeSvg(
      await blobToBase64(png),
      exportCanvas.width,
      exportCanvas.height,
      vectorAttribution,
    )
    return new Blob([svg], { type: "image/svg+xml" })
  }

  if (mimeType === "application/pdf") {
    const jpeg = await canvasToBlob(exportCanvas, "image/jpeg", IMAGE_QUALITY)
    const ratio = window.devicePixelRatio || 1
    const pdf = encodePdf(
      new Uint8Array(await jpeg.arrayBuffer()),
      exportCanvas.width,
      exportCanvas.height,
      exportCanvas.width / ratio,
      exportCanvas.height / ratio,
      vectorAttribution,
      vectorAttribution === null
        ? undefined
        : measureHelvetica(
            vectorAttribution,
            Math.max(8, Math.round(exportCanvas.height / ratio / 60)),
          ),
    )
    return new Blob([pdf], { type: "application/pdf" })
  }

  // Export the canvas to an image
  return canvasToBlob(exportCanvas, mimeType, IMAGE_QUALITY)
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

const canvasToBlob = (canvas: HTMLCanvasElement, mimeType: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error("Failed to export the map image"))
      },
      mimeType,
      quality,
    )
  })

const blobToBase64 = async (blob: Blob) => {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ""
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

const escapeXml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")

/**
 * Wrap a raster map image in an SVG document.
 * The basemap stays a raster image; the attribution is real SVG text.
 */
export const encodeSvg = (
  pngBase64: string,
  width: number,
  height: number,
  attributionText: string | null,
) => {
  const fontSize = Math.max(10, Math.round(height / 60))
  const padding = Math.round(fontSize * 0.6)
  const attribution =
    attributionText === null
      ? ""
      : `<text x="${width - padding}" y="${height - padding}" text-anchor="end" font-family="sans-serif" font-size="${fontSize}" fill="#000" stroke="#fff" stroke-width="${Math.max(2, Math.round(fontSize / 4))}" paint-order="stroke">${escapeXml(attributionText)}</text>`
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><image width="${width}" height="${height}" href="data:image/png;base64,${pngBase64}" xlink:href="data:image/png;base64,${pngBase64}"/>${attribution}</svg>\n`
}

/**
 * Encode text as a PDF literal string in WinAnsi (Latin-1) bytes.
 * Characters outside Latin-1 are replaced with "?".
 */
const pdfString = (value: string) => {
  const out: number[] = []
  for (const ch of value) {
    const code = ch.codePointAt(0)!
    if (code === 0x5c || code === 0x28 || code === 0x29) out.push(0x5c)
    out.push(code <= 0xff ? code : 0x3f)
  }
  return new Uint8Array(out)
}

/** Measure text with the same font metrics the PDF viewer uses for Helvetica. */
const measureHelvetica = (text: string, fontSize: number) => {
  const ctx = document.createElement("canvas").getContext("2d")!
  ctx.font = `${fontSize}px Helvetica, Arial, sans-serif`
  return ctx.measureText(text).width
}

/**
 * Build a single-page PDF embedding a JPEG map image.
 * Page size is in PDF points (1/72 inch). Attribution, when given, is drawn as
 * selectable Helvetica text on a white backing box.
 */
export const encodePdf = (
  jpeg: Uint8Array,
  pixelWidth: number,
  pixelHeight: number,
  pageWidth: number,
  pageHeight: number,
  attributionText: string | null,
  attributionWidth?: number,
) => {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  const offsets: number[] = []
  let length = 0
  const push = (chunk: Uint8Array | string) => {
    const bytes = typeof chunk === "string" ? encoder.encode(chunk) : chunk
    parts.push(bytes)
    length += bytes.length
  }
  const fmt = (n: number) => (Math.round(n * 100) / 100).toString()

  const contentParts: Uint8Array[] = []
  contentParts.push(
    encoder.encode(`q\n${fmt(pageWidth)} 0 0 ${fmt(pageHeight)} 0 0 cm\n/Im0 Do\nQ\n`),
  )
  if (attributionText !== null) {
    const fontSize = Math.max(8, Math.round(pageHeight / 60))
    const padding = Math.round(fontSize * 0.6)
    const textWidth = attributionWidth ?? attributionText.length * fontSize * 0.6
    const boxWidth = Math.min(pageWidth, textWidth + padding * 2)
    const boxHeight = fontSize + padding * 1.5
    contentParts.push(
      encoder.encode(
        `q\n1 1 1 rg\n${fmt(pageWidth - boxWidth)} 0 ${fmt(boxWidth)} ${fmt(boxHeight)} re f\nQ\n`,
      ),
    )
    contentParts.push(
      encoder.encode(
        `BT\n/F1 ${fontSize} Tf\n0 0 0 rg\n${fmt(pageWidth - boxWidth + padding)} ${fmt(padding * 0.9)} Td\n(`,
      ),
    )
    contentParts.push(pdfString(attributionText))
    contentParts.push(encoder.encode(") Tj\nET\n"))
  }

  push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")
  offsets.push(length)
  push("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n")
  offsets.push(length)
  push("2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n")
  offsets.push(length)
  push(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(pageWidth)} ${fmt(pageHeight)}] /Resources << /XObject << /Im0 4 0 R >> /Font << /F1 6 0 R >> /ProcSet [/PDF /ImageC /Text] >> /Contents 5 0 R >>\nendobj\n`,
  )
  offsets.push(length)
  push(
    `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${pixelWidth} /Height ${pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
  )
  push(jpeg)
  push("\nendstream\nendobj\n")
  offsets.push(length)
  const contentBytes = new Uint8Array(
    contentParts.reduce((n, part) => n + part.length, 0),
  )
  let at = 0
  for (const part of contentParts) {
    contentBytes.set(part, at)
    at += part.length
  }
  push(`5 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`)
  push(contentBytes)
  push("endstream\nendobj\n")
  offsets.push(length)
  push(
    "6 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>\nendobj\n",
  )

  const xrefOffset = length
  push("xref\n0 7\n0000000000 65535 f \n")
  for (const offset of offsets) {
    push(`${offset.toString().padStart(10, "0")} 00000 n \n`)
  }
  push(`trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const out = new Uint8Array(length)
  let pos = 0
  for (const part of parts) {
    out.set(part, pos)
    pos += part.length
  }
  return out
}
