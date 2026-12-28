import { BTooltip } from "@components/bootstrap-wrappers"
import { PageOrder, StandardPagination } from "@components/standard-pagination"
import { computeDiffRows, Tags } from "@components/tags"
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
import { defineRoute, routerNavigate } from "@index/router"
import { focusObjects } from "@map/layers/focus-layer"
import { convertRenderElementsData } from "@map/render-objects"
import { type ReadonlySignal, useSignal } from "@preact/signals"
import { type DataValid, Service } from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import { setPageTitle } from "@runtime/title"
import { tagsDiffStorage } from "@utils/local-storage"
import { queryParam } from "@utils/path-codecs"
import { t } from "i18next"
import type { Map as MaplibreMap } from "maplibre-gl"
import { useEffect, useRef } from "preact/hooks"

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

const LIMITS = ["10", "25", "50"] as const
type Limit = (typeof LIMITS)[number]

type TagChange = {
  ref: DataValid["ref"]
  before: string | undefined
  after: string | undefined
}

const TagHistory = ({ elements }: { elements: DataValid[] }) => {
  const changes = new Map<string, TagChange[]>()
  for (const { ref, tags, tagsOld } of elements) {
    // The server also supplies the predecessor of the oldest version on a page.
    // Comparing adjacent visible rows would miss a removal at that boundary.
    for (const { key, value, oldValue, status } of computeDiffRows(
      tags,
      tagsOld,
      true,
    )) {
      if (!status) continue

      const change = {
        ref,
        before: status === "deleted" ? value : oldValue,
        after: status === "deleted" ? undefined : value,
      }
      const history = changes.get(key)
      if (history) history.push(change)
      else changes.set(key, [change])
    }
  }

  if (!changes.size)
    return <p class="section text-body-secondary">{t("element.no_tag_changes")}</p>

  return (
    <div class="section pt-2">
      {[...changes]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, history]) => (
          <details
            key={key}
            class="border-bottom py-2 text-break"
          >
            <summary>
              <bdi class="fw-semibold">{key}</bdi>{" "}
              <span class="small text-body-secondary">
                {t("element.tag_changes", { count: history.length })}
              </span>
            </summary>
            <ol class="list-unstyled mb-0">
              {history.map(({ ref: { type, id, version }, before, after }) => (
                <li
                  key={version}
                  class="mt-2 ps-3"
                >
                  <a
                    class="small"
                    href={`/${getElementTypeSlug(type)}/${id}/history/${version}`}
                  >
                    {t("browse.version")} {version}
                  </a>
                  {before !== undefined && (
                    <div class="text-danger-emphasis">
                      −{" "}
                      <del>
                        <bdi>{before || '""'}</bdi>
                      </del>
                    </div>
                  )}
                  {after !== undefined && (
                    <div class="text-success-emphasis">
                      +{" "}
                      <ins>
                        <bdi>{after || '""'}</bdi>
                      </ins>
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </details>
        ))}
    </div>
  )
}

const ElementHistorySidebar = ({
  map,
  type,
  id,
  limit,
}: {
  map: MaplibreMap
  type: ReadonlySignal<ElementTypeSlug>
  id: ReadonlySignal<bigint>
  limit: ReadonlySignal<Limit>
}) => {
  const tagHistory = useSignal(false)
  const title = getPageTitle(type.value, id.toString())

  setPageTitle(title)

  // Effect: unfocus on unmount
  useEffect(() => () => focusObjects(map), [])

  return (
    <div class="sidebar-content">
      <div class="section pb-1">
        <SidebarHeader class="mb-1">
          <h2 class="sidebar-title">{title}</h2>
          <label class="d-flex align-items-center gap-2 mb-2">
            {t("element.versions_per_page")}
            <select
              class="form-select form-select-sm w-auto"
              value={limit.value}
              onChange={(e) =>
                routerNavigate(ElementHistoryRoute, {
                  type: type.value,
                  id: id.value,
                  limit: LIMITS[e.currentTarget.selectedIndex]!,
                })
              }
            >
              {LIMITS.map((value) => (
                <option
                  key={value}
                  value={value}
                >
                  {value}
                </option>
              ))}
            </select>
          </label>
          <div class="form-check ms-1">
            <label class="form-check-label">
              <input
                class="form-check-input"
                type="checkbox"
                autoComplete="off"
                checked={tagHistory.value}
                onChange={(e) => (tagHistory.value = e.currentTarget.checked)}
              />
              {t("element.tag_history")}
            </label>
          </div>
          {!tagHistory.value && (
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
          )}
        </SidebarHeader>
      </div>

      <StandardPagination
        method={Service.method.getHistory}
        request={{
          element: { type: ElementType[type.value], id: id.value },
          pageSize: Number(limit.value),
          tagsDiff: tagHistory.value || tagsDiffStorage.value,
        }}
        urlKey="page"
        ariaLabel={t("alt.elements_page_navigation")}
        pageOrder={PageOrder.desc_range}
        onLoad={() => focusObjects(map)}
        small
        navClassBottom="mb-0"
        spinnerClass="pt-4"
      >
        {(resp) =>
          tagHistory.value ? (
            <TagHistory elements={resp.elements} />
          ) : (
            <div class="section p-0">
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
          )
        }
      </StandardPagination>
    </div>
  )
}

export const ElementHistoryRoute = defineRoute({
  id: "element-history",
  path: "/:type/:id/history",
  params: { type: ElementTypeParam, id: ElementIdParam },
  query: {
    limit: queryParam.enum(LIMITS, { default: "10" }),
    page: queryParam.positiveInt(),
  },
  Component: ElementHistorySidebar,
})
