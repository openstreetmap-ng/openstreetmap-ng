import { BTooltip } from "@components/bootstrap-wrappers"
import { PageOrder, StandardPagination } from "@components/standard-pagination"
import { Tags } from "@components/tags"
import { SidebarHeader } from "@index/_action-sidebar"
import {
  ElementIdParam,
  ElementLocation,
  ElementMeta,
  ElementTypeParam,
  type ElementTypeSlug,
  elementFocusPaint,
  getElementTypeSlug,
} from "@index/element"
import { defineRoute } from "@index/router"
import { focusObjects } from "@map/layers/focus-layer"
import { convertRenderElementsData } from "@map/render-objects"
import { type ReadonlySignal, useSignal } from "@preact/signals"
import { type DataValid, Service } from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import { setPageTitle } from "@runtime/title"
import { tagsDiffStorage } from "@utils/local-storage"
import { queryParam } from "@utils/path-codecs"
import { currentUrlSignal, readUrlQueryParam, updateUrl } from "@utils/url-state"
import { t } from "i18next"
import type { Map as MaplibreMap } from "maplibre-gl"
import { useEffect, useRef } from "preact/hooks"

const HISTORY_SIZES = [5, 10, 20]
const LIMIT_QUERY = queryParam.positiveInt()

const getPageTitle = (type: ElementTypeSlug, id: string) => {
  switch (type) {
    case "node":
      return t("browse.node.history_title_html", { name: id })
    case "way":
      return t("browse.way.history_title_html", { name: id })
    case "relation":
      return t("browse.relation.history_title_html", { name: id })
  }
}

const ElementHistoryEntry = ({ map, data }: { map: MaplibreMap; data: DataValid }) => {
  const { type, id, version } = data.ref
  const isLatest = !data.nextVersion
  const location = data.location

  const elementsRef = useRef<ReturnType<typeof convertRenderElementsData>>()
  const getElements = () => {
    elementsRef.current ??= convertRenderElementsData(data.context.render)
    return elementsRef.current
  }

  return (
    <div class="version-section section position-relative">
      <a
        class={`stretched-link link-underline link-underline-opacity-0-hover version-badge badge mb-3 ${isLatest ? "is-latest" : ""}`}
        href={`/${getElementTypeSlug(type)}/${id}/history/${version}`}
        onMouseEnter={() => focusObjects(map, getElements(), elementFocusPaint)}
        onMouseLeave={() => focusObjects(map)}
      >
        {t("browse.version")} {version}
      </a>

      <ElementMeta data={data} />

      {location && (
        <ElementLocation
          map={map}
          location={location}
        />
      )}

      <Tags
        tags={data.tags}
        tagsOld={data.tagsOld}
        diff={tagsDiffStorage.value && version > 1}
      />
    </div>
  )
}

// History is newest first. Keep the two endpoints in chronological order.
const VersionComparison = ({ elements }: { elements: readonly DataValid[] }) => {
  const older = useSignal(elements.length - 1)
  const newer = useSignal(0)
  const before = elements[older.value]!
  const after = elements[newer.value]!
  const changed = (tags: Record<string, string>, other: Record<string, string>) =>
    Object.fromEntries(
      Object.entries(tags).filter(([key, value]) => other[key] !== value),
    )
  const tags = changed(after.tags, before.tags)
  const tagsOld = changed(before.tags, after.tags)
  const from = before.location
  const to = after.location

  return (
    <details class="section">
      <summary>{t("element.compare_versions")}</summary>
      <div class="d-flex gap-2 my-2">
        {[older, newer].map((selection) => (
          <label
            class="flex-fill"
            key={selection === older ? "older" : "newer"}
          >
            {selection === older
              ? t("element.older_version")
              : t("element.newer_version")}
            <select
              class="form-select form-select-sm"
              value={selection.value}
              onChange={(e) => {
                selection.value = Number(e.currentTarget.value)
              }}
            >
              {elements.map(({ ref }, index) => (
                <option
                  key={ref.version}
                  value={index}
                  disabled={
                    selection === older ? index <= newer.value : index >= older.value
                  }
                >
                  {t("browse.version")} {ref.version}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {from && to && (from.lon !== to.lon || from.lat !== to.lat) && (
        <p
          class="small text-break"
          dir="ltr"
        >
          {from.lat}, {from.lon} → {to.lat}, {to.lon}
        </p>
      )}
      {Object.keys(tags).length || Object.keys(tagsOld).length ? (
        <Tags
          tags={tags}
          tagsOld={tagsOld}
          diff
        />
      ) : (
        <p class="text-body-secondary mb-0">{t("element.unchanged_tags")}</p>
      )}
    </details>
  )
}

const ElementHistorySidebar = ({
  map,
  type,
  id,
}: {
  map: MaplibreMap
  type: ReadonlySignal<ElementTypeSlug>
  id: ReadonlySignal<bigint>
}) => {
  const title = getPageTitle(type.value, id.toString())

  const limit = readUrlQueryParam("limit", LIMIT_QUERY, currentUrlSignal.value)
  const pageSize = limit && HISTORY_SIZES.includes(limit) ? limit : 10

  setPageTitle(title)

  // Effect: unfocus on unmount
  useEffect(() => () => focusObjects(map), [])

  return (
    <div class="sidebar-content">
      <div class="section pb-1">
        <SidebarHeader class="mb-1">
          <h2 class="sidebar-title">{title}</h2>
          <div class="form-check ms-1">
            <label class="form-check-label">
              <input
                class="form-check-input"
                type="checkbox"
                autoComplete="off"
                checked={tagsDiffStorage.value}
                onChange={(e) => {
                  const checked = e.currentTarget.checked
                  tagsDiffStorage.value = checked
                }}
              />
              {t("element.tags_diff_mode")}
              <BTooltip title={t("element.highlight_changed_tags_between_versions")}>
                <i class="bi bi-question-circle ms-1-5" />
              </BTooltip>
            </label>
          </div>
        </SidebarHeader>
        <label class="d-flex align-items-center gap-2 my-2">
          {t("element.versions_per_page")}
          <select
            class="form-select form-select-sm w-auto"
            value={pageSize}
            onChange={(e) => {
              const value = e.currentTarget.value
              updateUrl((url) => {
                url.searchParams.delete("page")
                if (value === "10") url.searchParams.delete("limit")
                else url.searchParams.set("limit", value)
              }, "push")
            }}
          >
            {HISTORY_SIZES.map((size) => (
              <option
                key={size}
                value={size}
              >
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      <StandardPagination
        method={Service.method.getHistory}
        request={{
          element: { type: ElementType[type.value], id: id.value },
          pageSize,
          tagsDiff: tagsDiffStorage.value,
        }}
        urlKey="page"
        ariaLabel={t("alt.elements_page_navigation")}
        pageOrder={PageOrder.desc_range}
        onLoad={() => focusObjects(map)}
        small
        navClassBottom="mb-0"
        spinnerClass="pt-4"
      >
        {(resp) => (
          <div class="section p-0">
            {resp.elements.length > 1 && (
              <VersionComparison
                key={resp.elements[0]!.ref.version}
                elements={resp.elements}
              />
            )}
            <div>
              {resp.elements.map((entry) => (
                <ElementHistoryEntry
                  key={entry.ref.version}
                  map={map}
                  data={entry}
                />
              ))}
            </div>
          </div>
        )}
      </StandardPagination>
    </div>
  )
}

export const ElementHistoryRoute = defineRoute({
  id: "element-history",
  path: "/:type/:id/history",
  params: { type: ElementTypeParam, id: ElementIdParam },
  Component: ElementHistorySidebar,
})
