import { convertRenderElementsData, renderObjects } from "@map/render-objects"
import type { DataValid as ChangesetData } from "@proto/changeset_pb"
import type { DataValid as ElementData } from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import type { FeatureCollection } from "geojson"

export const MAX_DIFF_ELEMENTS = 200
export type DiffVersion = { type: ElementType; id: bigint; version: bigint }
type VersionLoader = (ref: DiffVersion, signal: AbortSignal) => Promise<ElementData>
export class DiffTooLargeError extends Error {
  override name = "DiffTooLargeError"
}

export const makeDiff = (features: FeatureCollection["features"]) => ({
  type: "FeatureCollection" as const,
  features,
  hasVersionGaps: features.some((feature) => feature.properties?.versionGap),
})

export const loadChangesetDiff = async (
  data: ChangesetData,
  load: VersionLoader,
  signal: AbortSignal,
): Promise<FeatureCollection & { hasVersionGaps: boolean }> => {
  signal.throwIfAborted()
  const controller = new AbortController()
  const requestSignal = AbortSignal.any([signal, controller.signal])
  const groups = new Map<
    string,
    { first: DiffVersion; last: DiffVersion; visible: boolean; versions: Set<bigint> }
  >()
  for (const [elements, type] of [
    [data.nodes, ElementType.node],
    [data.ways, ElementType.way],
  ] as const) {
    for (const element of elements) {
      const key = `${type}/${element.id}`
      const ref = { type, id: element.id, version: element.version }
      const group = groups.get(key)
      if (!group) {
        groups.set(key, {
          first: ref,
          last: ref,
          visible: element.visible,
          versions: new Set([ref.version]),
        })
      } else {
        group.versions.add(ref.version)
        if (ref.version < group.first.version) group.first = ref
        if (ref.version >= group.last.version) {
          group.last = ref
          group.visible = element.visible
        }
      }
    }
  }
  if (groups.size > MAX_DIFF_ELEMENTS) throw new DiffTooLargeError()
  const jobs: { ref: DiffVersion; phase: "before" | "after"; versionGap: boolean }[] = []
  for (const { first, last, visible, versions } of groups.values()) {
    const versionGap = last.version - first.version + 1n > BigInt(versions.size)
    if (first.version > 1n)
      jobs.push({ ref: { ...first, version: first.version - 1n }, phase: "before", versionGap })
    if (visible) jobs.push({ ref: last, phase: "after", versionGap })
  }
  const results: FeatureCollection["features"][] = new Array(jobs.length)
  let index = 0
  const worker = async () => {
    while (index < jobs.length) {
      requestSignal.throwIfAborted()
      const i = index++
      const { ref, phase, versionGap } = jobs[i]!
      const response = await load(ref, requestSignal)
      requestSignal.throwIfAborted()
      if (
        response.ref.type !== ref.type ||
        response.ref.id !== ref.id ||
        response.ref.version !== ref.version
      )
        throw new Error("Mismatched version response")
      // Restoring a deleted object has no visible geometry at its before endpoint.
      if (!response.visible && phase === "before") {
        results[i] = []
        continue
      }
      const objects = convertRenderElementsData(response.context.render).filter(
        (object) =>
          object.type === ElementType[ref.type] &&
          object.id === ref.id &&
          // Missing nodes can leave isolated positions between valid way segments.
          (object.type !== "way" || object.geom.length >= 2),
      )
      if (!response.visible || !objects.length) throw new Error("Missing version geometry")
      results[i] = renderObjects(objects, { renderAreas: false }).features.map((feature, n) => ({
        ...feature,
        id: `${ref.type}/${ref.id}/${phase}/${n}`,
        properties: { ...feature.properties, phase, version: ref.version.toString(), versionGap },
      }))
    }
  }
  try {
    await Promise.all(Array.from({ length: Math.min(4, jobs.length) }, worker))
  } catch (error) {
    controller.abort()
    throw error
  }
  return makeDiff(results.flat())
}
