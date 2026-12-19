import { BTooltip } from "@components/bootstrap-wrappers"
import { Time } from "@components/datetime-inputs"
import { PageOrder, StandardPagination } from "@components/standard-pagination"
import { Tags } from "@components/tags"
import { SidebarHeader, SidebarResourceBody, useSidebar } from "@index/_action-sidebar"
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
import { type ReadonlySignal, useComputed, useSignal } from "@preact/signals"
import {
  type DataValid,
  GetHistorySummaryResponse_Change as Change,
  Service,
} from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import { setPageTitle } from "@runtime/title"
import { tagsDiffStorage } from "@utils/local-storage"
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

const CHANGE_LABELS = {
  [Change.unknown]: t("element.history.previous_unavailable"),
  [Change.created]: t("element.history.created"),
  [Change.deleted]: t("element.history.deleted"),
  [Change.restored]: t("element.history.restored"),
  [Change.tags]: t("element.history.tags"),
  [Change.location]: t("element.history.location"),
  [Change.members]: t("element.history.members"),
  [Change.roles]: t("element.history.roles"),
}

const HistorySummary = ({
  type,
  id,
  limit,
}: {
  type: ReadonlySignal<ElementTypeSlug>
  id: ReadonlySignal<bigint>
  limit: ReadonlySignal<number>
}) => {
  const { resource } = useSidebar(
    useComputed(() =>
      !limit.value
        ? null
        : {
            element: { type: ElementType[type.value], id: id.value },
            limit: limit.value,
          },
    ),
    Service.method.getHistorySummary,
  )
  const structureOnly = useSignal(false)

  return (
    <div class="section position-relative">
      <label class="form-check">
        <input
          type="checkbox"
          class="form-check-input"
          checked={structureOnly.value}
          onChange={(e) => (structureOnly.value = e.currentTarget.checked)}
        />
        {type.value === "node"
          ? t("element.history.moves_only")
          : t("element.history.members_only")}
      </label>
      <SidebarResourceBody
        resource={resource}
        notFound={() => <p>{t("browse.not_found.title")}</p>}
      >
        {({ revisions }) => {
          const visible = structureOnly.value
            ? revisions.filter(({ changes }) =>
                changes.some(
                  (change) =>
                    change === Change.location ||
                    change === Change.members ||
                    change === Change.roles,
                ),
              )
            : revisions
          if (!visible.length)
            return <p class="my-2">{t("element.history.no_matches")}</p>
          return (
            <ol class="list-unstyled mb-0">
              {visible.map(({ ref, changes, createdAt, changesetId }) => (
                <li
                  key={ref.version}
                  class="border-top py-2"
                >
                  <a
                    class="fw-semibold me-2"
                    href={`/${getElementTypeSlug(ref.type)}/${ref.id}/history/${ref.version}`}
                  >
                    {t("browse.version")} {ref.version}
                  </a>
                  {changes.length
                    ? changes.map((change) => CHANGE_LABELS[change]).join(", ")
                    : t("element.history.unchanged")}
                  <div class="small text-body-secondary">
                    <Time
                      unix={createdAt}
                      dateStyle="medium"
                    />{" "}
                    {t("browse.in_changeset")}{" "}
                    <a href={`/changeset/${changesetId}`}>#{changesetId}</a>
                  </div>
                </li>
              ))}
            </ol>
          )
        }}
      </SidebarResourceBody>
    </div>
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
  const limit = useSignal(0)

  setPageTitle(title)

  // Effect: unfocus on unmount
  useEffect(() => () => focusObjects(map), [])

  return (
    <div class="sidebar-content">
      <div class="section pb-1">
        <SidebarHeader class="mb-1">
          <h2 class="sidebar-title">{title}</h2>
          <select
            class="form-select form-select-sm my-2"
            aria-label={t("element.history.view")}
            value={limit.value}
            onChange={(e) => {
              focusObjects(map)
              limit.value = Number(e.currentTarget.value)
            }}
          >
            <option value={0}>{t("element.history.full")}</option>
            {[10, 25, 50].map((count) => (
              <option
                key={count}
                value={count}
              >
                {t("element.history.summary", { count })}
              </option>
            ))}
          </select>
          {limit.value === 0 && (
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

      {limit.value ? (
        <HistorySummary
          type={type}
          id={id}
          limit={limit}
        />
      ) : (
        <StandardPagination
          method={Service.method.getHistory}
          request={{
            element: { type: ElementType[type.value], id: id.value },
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
      )}
    </div>
  )
}

export const ElementHistoryRoute = defineRoute({
  id: "element-history",
  path: "/:type/:id/history",
  params: { type: ElementTypeParam, id: ElementIdParam },
  Component: ElementHistorySidebar,
})
