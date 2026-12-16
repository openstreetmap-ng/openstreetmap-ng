import { BTooltip } from "@components/bootstrap-wrappers"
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
  type GetTagHistoryResponse_Version,
  Service,
} from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import { setPageTitle } from "@runtime/title"
import { tagsDiffStorage } from "@utils/local-storage"
import { queryParam } from "@utils/path-codecs"
import {
  currentUrlSignal,
  readUrlQueryParam,
  updateUrlQueryParam,
} from "@utils/url-state"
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

const TAG_LIMITS = ["10", "25", "50"] as const
const TAG_HISTORY = queryParam.enum(TAG_LIMITS)

// Keep missing tags distinct from a deleted element and an empty tag value.
// Only join consecutive versions, never infer a change outside the window.
const tagRanges = (versions: GetTagHistoryResponse_Version[], key: string) => {
  const ranges: { newest: bigint; oldest: bigint; value: string | null | undefined }[] =
    []
  for (const { version, tags, visible } of versions) {
    const value = !visible ? null : Object.hasOwn(tags, key) ? tags[key] : undefined
    const last = ranges.at(-1)
    if (last && last.oldest === version + 1n && last.value === value) {
      last.oldest = version
    } else {
      ranges.push({ newest: version, oldest: version, value })
    }
  }
  return ranges
}

const TagHistory = ({
  type,
  id,
  limit,
}: {
  type: ReadonlySignal<ElementTypeSlug>
  id: ReadonlySignal<bigint>
  limit: number
}) => {
  const selected = useSignal("")
  const { resource } = useSidebar(
    useComputed(() => ({
      element: { type: ElementType[type.value], id: id.value },
      limit,
    })),
    Service.method.getTagHistory,
  )
  const path = `/${type.value}/${id.value}/history`

  return (
    <div class="section">
      <SidebarResourceBody
        resource={resource}
        notFound={() => t("browse.not_found.title")}
      >
        {({ versions }) => {
          const keys = [
            ...new Set(versions.flatMap((entry) => Object.keys(entry.tags))),
          ].sort()
          if (!keys.length) return <p>{t("element.no_tags_in_range")}</p>
          const key = keys.includes(selected.value) ? selected.value : keys[0]!
          return (
            <>
              <label class="d-block mb-2">
                {t("element.tag_key")}
                <select
                  class="form-select form-select-sm"
                  value={key}
                  onChange={(e) => (selected.value = e.currentTarget.value)}
                >
                  {keys.map((name) => (
                    <option
                      key={name}
                      value={name}
                    >
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <table class="table table-sm align-middle">
                <thead>
                  <tr>
                    <th scope="col">{t("browse.version")}</th>
                    <th
                      scope="col"
                      class="text-break"
                    >
                      <bdi>{key}</bdi>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {tagRanges(versions, key).map(({ newest, oldest, value }) => (
                    <tr key={newest}>
                      <th
                        scope="row"
                        class="text-nowrap"
                        dir="ltr"
                      >
                        <a href={`${path}/${oldest}`}>v{oldest}</a>
                        {newest !== oldest && (
                          <>
                            –<a href={`${path}/${newest}`}>v{newest}</a>
                          </>
                        )}
                      </th>
                      <td class="text-break">
                        {value == null ? (
                          <em class="text-body-secondary">
                            {value === null
                              ? t("element.deleted_version")
                              : t("element.tag_absent")}
                          </em>
                        ) : (
                          <bdi>{value || '""'}</bdi>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )
        }}
      </SidebarResourceBody>
    </div>
  )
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
  const depth = readUrlQueryParam("tag_history", TAG_HISTORY, currentUrlSignal.value)

  setPageTitle(title)

  // Effect: unfocus on unmount
  useEffect(() => () => focusObjects(map), [map, depth])

  return (
    <div class="sidebar-content">
      <div class="section pb-1">
        <SidebarHeader class="mb-1">
          <h2 class="sidebar-title">{title}</h2>
          <select
            class="form-select form-select-sm mb-2"
            aria-label={t("element.history_view")}
            value={depth ?? ""}
            onChange={(e) =>
              updateUrlQueryParam(
                "tag_history",
                TAG_HISTORY,
                TAG_LIMITS.find((limit) => limit === e.currentTarget.value),
                "push",
              )
            }
          >
            <option value="">{t("element.version_history")}</option>
            {TAG_LIMITS.map((limit) => (
              <option
                key={limit}
                value={limit}
              >
                {t("element.tag_history", { limit })}
              </option>
            ))}
          </select>
          {!depth && (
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

      {depth ? (
        <TagHistory
          key={`${type.value}/${id.value}/${depth}`}
          type={type}
          id={id}
          limit={Number(depth)}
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
