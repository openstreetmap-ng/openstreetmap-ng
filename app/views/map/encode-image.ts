// Canvas encoders silently substitute PNG for unknown MIME types. Keep the
// rendered map (including the marker and crop) and encode documents separately.
const raster = (canvas: HTMLCanvasElement, mimeType: string) =>
  new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) resolve(blob)
        else reject(new Error("Failed to export the map image"))
      },
      mimeType,
      0.98,
    )
  })

const svg = (canvas: HTMLCanvasElement, label: string) => {
  const { width, height } = canvas
  const ns = "http://www.w3.org/2000/svg"
  const root = document.createElementNS(ns, "svg")
  root.setAttribute("viewBox", `0 0 ${width} ${height}`)
  root.setAttribute("width", String(width))
  root.setAttribute("height", String(height))
  const image = document.createElementNS(ns, "image")
  image.setAttribute("width", "100%")
  image.setAttribute("height", "100%")
  image.setAttribute("href", canvas.toDataURL("image/png"))
  root.append(image)

  if (label) {
    const ctx = canvas.getContext("2d")!
    ctx.font = "16px sans-serif"
    const textWidth = ctx.measureText(label).width
    const scale = Math.min(
      window.devicePixelRatio,
      width / (textWidth + 20),
      height / 36,
    )
    const group = document.createElementNS(ns, "g")
    group.setAttribute("transform", `translate(${width} ${height}) scale(${scale})`)
    const box = document.createElementNS(ns, "rect")
    box.setAttribute("x", String(-textWidth - 20))
    box.setAttribute("y", "-36")
    box.setAttribute("width", String(textWidth + 20))
    box.setAttribute("height", "36")
    box.setAttribute("fill", "white")
    const text = document.createElementNS(ns, "text")
    text.setAttribute("x", String(-textWidth - 10))
    text.setAttribute("y", "-12")
    text.setAttribute("font-family", "sans-serif")
    text.setAttribute("font-size", "16")
    text.setAttribute("textLength", String(textWidth))
    text.setAttribute("lengthAdjust", "spacingAndGlyphs")
    text.textContent = label
    group.append(box, text)
    root.append(group)
  }

  return new Blob([new XMLSerializer().serializeToString(root)], {
    type: "image/svg+xml",
  })
}

const pdf = async (canvas: HTMLCanvasElement, label: string) => {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib")
  const doc = await PDFDocument.create()
  // 72 points per inch at 96 CSS pixels per inch, regardless of backing resolution.
  const scale = Math.min(
    0.75 / window.devicePixelRatio,
    14400 / Math.max(canvas.width, canvas.height),
  )
  const width = canvas.width * scale
  const height = canvas.height * scale
  const page = doc.addPage([width, height])
  const font = doc.embedStandardFont(StandardFonts.Helvetica)
  const supported = new Set(font.getCharacterSet())
  if (label && ![...label].every((c) => supported.has(c.codePointAt(0)!))) {
    // The built-in PDF font only supports WinAnsi. Let the browser render
    // localized credits outside that repertoire using its own fonts.
    drawAttribution(canvas, label)
    label = ""
  }
  const png = await raster(canvas, "image/png")
  const image = await doc.embedPng(await png.arrayBuffer())
  page.drawImage(image, { width, height })
  if (label) {
    const textWidth = font.widthOfTextAtSize(label, 12)
    const fit = Math.min(1, width / (textWidth + 15), height / 27)
    const boxWidth = (textWidth + 15) * fit
    page.drawRectangle({
      x: width - boxWidth,
      y: 0,
      width: boxWidth,
      height: 27 * fit,
      color: rgb(1, 1, 1),
    })
    page.drawText(label, {
      font,
      size: 12 * fit,
      x: width - boxWidth + 7.5 * fit,
      y: 9 * fit,
    })
  }
  return new Blob([new Uint8Array(await doc.save())], { type: "application/pdf" })
}

const drawAttribution = (canvas: HTMLCanvasElement, label: string) => {
  const ctx = canvas.getContext("2d", { alpha: false })!
  ctx.font = "500 16px sans-serif"
  ctx.textAlign = "left"
  ctx.textBaseline = "top"
  const textWidth = ctx.measureText(label).width
  const scale = Math.min(
    window.devicePixelRatio,
    canvas.width / (textWidth + 20),
    canvas.height / 36,
  )
  ctx.translate(canvas.width, canvas.height)
  ctx.scale(scale, scale)
  ctx.fillStyle = "white"
  ctx.fillRect(-textWidth - 20, -36, textWidth + 20, 36)
  ctx.fillStyle = "black"
  ctx.fillText(label, -textWidth - 10, -26)
}

export const encodeMapImage = (
  canvas: HTMLCanvasElement,
  mimeType: string,
  label: string,
) => {
  if (!canvas.width || !canvas.height) throw new Error("Empty map export")
  if (mimeType === "image/svg+xml") return svg(canvas, label)
  if (mimeType === "application/pdf") return pdf(canvas, label)
  if (label) drawAttribution(canvas, label)
  return raster(canvas, mimeType)
}
