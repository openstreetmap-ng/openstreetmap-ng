import { useComputed, useSignal, type Signal } from "@preact/signals"
import type { DataValid } from "@proto/changeset_pb"
import { Service } from "@proto/element_pb"
import { useDisposeSignalEffect } from "@utils/dispose-scope"
import { rpcUnary } from "@utils/rpc"
import { t } from "i18next"
import type { FeatureCollection } from "geojson"
import { LngLatBounds, type GeoJSONSource, type Map as MaplibreMap } from "maplibre-gl"
import { DiffTooLargeError, loadChangesetDiff, MAX_DIFF_ELEMENTS } from "./_changeset-diff"

const SOURCE = "changeset-diff"
const LAYERS = ["changeset-diff-line", "changeset-diff-point"]
const empty: FeatureCollection = { type: "FeatureCollection", features: [] }

export const ChangesetDiffControl = ({
  data,
  map,
  active,
}: {
  data: DataValid
  map: MaplibreMap
  active: Signal<boolean>
}) => {
  const status = useSignal<"idle" | "loading" | "ready" | "error" | "large">("idle")
  const features = useSignal(empty)
  const hasVersionGaps = useSignal(false)
  const phase = useSignal("all")
  const retry = useSignal(0)
  useDisposeSignalEffect((scope) => {
    if (!active.value) return
    retry.value
    status.value = "loading"
    void loadChangesetDiff(
      data,
      async (ref, signal) =>
        (await rpcUnary(Service.method.get)({ ref: { case: "version", value: ref } }, { signal }))
          .element,
      scope.signal,
    )
      .then((result) => {
        if (scope.signal.aborted) return
        let bounds = new LngLatBounds()
        const shifted = new LngLatBounds()
        const extend = ([lng, lat]: number[]) => {
          bounds.extend([lng, lat])
          shifted.extend([lng < 0 ? lng + 360 : lng, lat])
        }
        for (const feature of result.features) {
          const geometry = feature.geometry
          if (geometry.type === "Point") extend(geometry.coordinates)
          else if (geometry.type === "LineString")
            for (const point of geometry.coordinates) extend(point)
        }
        // Fit a date-line crossing in the world copy nearest the camera.
        if (
          !bounds.isEmpty() &&
          bounds.getEast() - bounds.getWest() > 180 &&
          shifted.getEast() - shifted.getWest() < 180 &&
          map.getRenderWorldCopies()
        ) {
          const offset = 360 * Math.round((map.getCenter().lng - shifted.getCenter().lng) / 360)
          bounds = new LngLatBounds([
            shifted.getWest() + offset,
            shifted.getSouth(),
            shifted.getEast() + offset,
            shifted.getNorth(),
          ])
        }
        if (!bounds.isEmpty()) map.fitBounds(bounds, { padding: 35, maxZoom: 18, duration: 0 })
        features.value = result
        hasVersionGaps.value = result.hasVersionGaps
        status.value = "ready"
      })
      .catch((error) => {
        if (!scope.signal.aborted)
          status.value = error instanceof DiffTooLargeError ? "large" : "error"
      })
  })
  const visible = useComputed<FeatureCollection>(() => {
    if (status.value !== "ready") return empty
    const selected = phase.value
    if (selected === "all") return features.value
    return {
      type: "FeatureCollection",
      features: features.value.features.filter((f) => f.properties?.phase === selected),
    }
  })
  useDisposeSignalEffect((scope) => {
    if (!active.value) return
    const filtered = visible.value
    const draw = () => {
      map.off("idle", draw)
      if (!map.getSource(SOURCE)) map.addSource(SOURCE, { type: "geojson", data: filtered })
      else map.getSource<GeoJSONSource>(SOURCE)!.setData(filtered)
      if (!map.getLayer(LAYERS[0]!))
        map.addLayer({
          id: LAYERS[0]!,
          type: "line",
          source: SOURCE,
          filter: ["==", ["geometry-type"], "LineString"],
          paint: {
            "line-color": ["match", ["get", "phase"], "before", "#c23632", "#16834a"],
            "line-width": 4,
          },
        })
      if (!map.getLayer(LAYERS[1]!))
        map.addLayer({
          id: LAYERS[1]!,
          type: "circle",
          source: SOURCE,
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-color": ["match", ["get", "phase"], "before", "#c23632", "#16834a"],
            "circle-radius": ["match", ["get", "phase"], "before", 9, 6],
            "circle-stroke-width": 1,
            "circle-stroke-color": "#ffffff",
          },
        })
    }
    if (map.isStyleLoaded()) draw()
    else {
      // Pending sources can delay style readiness without another style.load.
      map.once("idle", draw)
      scope.defer(() => map.off("idle", draw))
    }
    map.on("style.load", draw)
    scope.defer(() => map.off("style.load", draw))
    scope.defer(() => {
      for (const id of LAYERS) if (map.getLayer(id)) map.removeLayer(id)
      if (map.getSource(SOURCE)) map.removeSource(SOURCE)
    })
  })
  return (
    <div class="my-3">
      <button
        type="button"
        class="btn btn-sm btn-outline-primary"
        aria-pressed={active.value}
        onClick={() => {
          active.value = !active.value
        }}
      >
        <i class={`bi ${active.value ? "bi-x-lg" : "bi-intersect"} me-2`} />
        {t(active.value ? "changeset_diff.close" : "changeset_diff.open")}
      </button>
      {active.value && (
        <>
          <div
            class="btn-group btn-group-sm d-flex mt-2"
            role="group"
            aria-label={t("changeset_diff.view")}
          >
            {["all", "before", "after"].map((value) => (
              <button
                key={value}
                type="button"
                class={`btn btn-outline-secondary ${phase.value === value ? "active" : ""}`}
                aria-pressed={phase.value === value}
                onClick={() => {
                  phase.value = value
                }}
              >
                {t(`changeset_diff.${value}`)}
              </button>
            ))}
          </div>
          <div
            class="small mt-2"
            role="status"
          >
            {status.value === "loading" && t("browse.start_rjs.loading")}
            {status.value === "large" && t("changeset_diff.large", { count: MAX_DIFF_ELEMENTS })}
            {status.value === "error" && (
              <>
                {t("changeset_diff.error")}{" "}
                <button
                  type="button"
                  class="btn btn-link btn-sm p-0"
                  onClick={() => {
                    retry.value++
                  }}
                >
                  {t("changeset_diff.retry")}
                </button>
              </>
            )}
            {status.value === "ready" && (
              <span>
                <span class="text-danger">{t("changeset_diff.before")}</span>
                {" / "}
                <span class="text-success">{t("changeset_diff.after")}</span>
                {!visible.value.features.length &&
                  (features.value.features.length
                    ? ` · ${t("changeset_diff.empty_phase")}`
                    : ` · ${t("changeset_diff.empty")}`)}
              </span>
            )}
            {status.value === "ready" && hasVersionGaps.value && (
              <p class="text-muted mb-0">{t("changeset_diff.version_gaps")}</p>
            )}
            {!!data.relations.length && (
              <p class="text-muted mb-0">
                {t("changeset_diff.relations", { count: data.relations.length })}
              </p>
            )}
          </div>
        </>
      )}
    </div>
  )
}
