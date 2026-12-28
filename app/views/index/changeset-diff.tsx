import { SidebarResourceBody, useSidebar } from "@index/_action-sidebar"
import {
  ElementsSection,
  elementFocusPaint,
  getElementTypeLabel,
  getElementTypeSlug,
} from "@index/element"
import { focusObjects } from "@map/layers/focus-layer"
import { convertRenderElementsData } from "@map/render-objects"
import { type Signal, useComputed, useSignal, useSignalEffect } from "@preact/signals"
import type { DataValid as Changeset } from "@proto/changeset_pb"
import {
  type Data_Context_EntryValid as Member,
  type GetDiffResponseValid,
  Service,
} from "@proto/element_pb"
import { ElementType } from "@proto/shared_pb"
import { t } from "i18next"
import type { Map as MaplibreMap } from "maplibre-gl"
import { useMemo } from "preact/hooks"

const sameMember = (a: Member, b: Member) =>
  a.ref.type === b.ref.type &&
  a.ref.id === b.ref.id &&
  a.roles.length === b.roles.length &&
  a.roles.every((role, i) => role === b.roles[i])

// Trim only identical ends. A set would lose repeated stops, reversed ways
// and role changes. A single changed span keeps this linear for long ways.
const memberSpan = (before: Member[], after: Member[]) => {
  let start = 0
  let endBefore = before.length
  let endAfter = after.length
  while (
    start < Math.min(endBefore, endAfter) &&
    sameMember(before[start]!, after[start]!)
  )
    start++
  while (
    endBefore > start &&
    endAfter > start &&
    sameMember(before[endBefore - 1]!, after[endAfter - 1]!)
  ) {
    endBefore--
    endAfter--
  }
  return Array.from({ length: Math.max(endBefore, endAfter) - start }, (_, offset) => {
    const i = start + offset
    return {
      position: i + 1,
      before: i < endBefore ? before[i] : undefined,
      after: i < endAfter ? after[i] : undefined,
    }
  })
}

const MemberCell = ({ member }: { member: Member | undefined }) => (
  <td class="text-break">
    {member ? (
      <>
        <a href={`/${getElementTypeSlug(member.ref.type)}/${member.ref.id}`}>
          {getElementTypeLabel(member.ref.type)} {member.ref.id}
        </a>
        {member.roles.map(
          (role, i) =>
            role && (
              <bdi
                class="ms-1"
                key={i}
              >
                {role}
              </bdi>
            ),
        )}
      </>
    ) : (
      "—"
    )}
  </td>
)

const coordinates = (location: GetDiffResponseValid["after"]["location"]) =>
  location ? `${location.lat.toFixed(7)}, ${location.lon.toFixed(7)}` : undefined

const Details = ({ before, after }: GetDiffResponseValid) => {
  const oldTags = new Map(Object.entries(before?.tags ?? {}))
  const newTags = new Map(Object.entries(after.tags))
  const keys = [...new Set([...oldTags.keys(), ...newTags.keys()])]
    .filter((k) => oldTags.get(k) !== newTags.get(k))
    .sort()
  const oldPoint = coordinates(before?.location)
  const newPoint = coordinates(after.location)
  const members = memberSpan(before?.context.members ?? [], after.context.members)

  return (
    <>
      {oldPoint !== newPoint && (
        <div
          class="my-2"
          dir="ltr"
        >
          {oldPoint && (
            <div>
              <del>{oldPoint}</del>
            </div>
          )}
          {newPoint && (
            <div>
              <ins>{newPoint}</ins>
            </div>
          )}
        </div>
      )}
      {keys.map((key) => (
        <div
          key={key}
          class="mt-2 text-break"
        >
          <bdi class="fw-semibold">{key}</bdi>
          {oldTags.has(key) && (
            <div class="text-danger-emphasis">
              −{" "}
              <del>
                <bdi>{oldTags.get(key) || '""'}</bdi>
              </del>
            </div>
          )}
          {newTags.has(key) && (
            <div class="text-success-emphasis">
              +{" "}
              <ins>
                <bdi>{newTags.get(key) || '""'}</bdi>
              </ins>
            </div>
          )}
        </div>
      ))}
      <ElementsSection
        items={members}
        keyFn={(row) => String(row.position)}
        title={(count) => `${t("changeset.member_span")} (${count})`}
        renderRow={(row) => (
          <tr>
            <th scope="row">#{row.position}</th>
            <MemberCell member={row.before} />
            <MemberCell member={row.after} />
          </tr>
        )}
      />
      {!keys.length && !members.length && oldPoint === newPoint && (
        <p class="small text-body-secondary mt-2">{t("changeset.no_diff")}</p>
      )}
    </>
  )
}

type Revision = { type: ElementType; id: bigint; version: bigint }
export type DiffPreview = {
  side: "before" | "after"
  objects: ReturnType<typeof convertRenderElementsData>
}

export const focusDiff = (map: MaplibreMap, preview: DiffPreview) => {
  const color = preview.side === "before" ? "#c43e31" : "#158450"
  focusObjects(map, preview.objects, {
    ...elementFocusPaint,
    "circle-color": color,
    "circle-stroke-color": color,
    "line-color": color,
    "fill-color": color,
  })
}

const Comparison = ({
  result,
  preview,
}: {
  result: GetDiffResponseValid
  preview: Signal<DiffPreview | null>
}) => {
  const side = useSignal<DiffPreview["side"]>(result.after.visible ? "after" : "before")
  const objects = useComputed<DiffPreview["objects"]>(() => {
    const entry = result[side.value]
    if (entry?.location) {
      const { lon, lat } = entry.location
      return [{ type: "node", id: entry.ref.id, geom: [lon, lat] }]
    }
    return convertRenderElementsData(entry?.context.render)
  })
  useSignalEffect(() => {
    preview.value = { side: side.value, objects: objects.value }
    return () => {
      preview.value = null
    }
  })

  return (
    <>
      <div class="d-flex gap-2 mt-2">
        {(["before", "after"] as const).map((key) => {
          const entry = result[key]
          const selected = side.value === key
          return (
            <div
              class="flex-fill text-center"
              key={key}
            >
              <button
                type="button"
                class={`btn btn-sm w-100 btn-outline-${key === "before" ? "danger" : "success"}${selected ? " active" : ""}`}
                aria-pressed={selected}
                disabled={!entry?.visible}
                onClick={() => (side.value = key)}
              >
                {key === "before" ? t("changeset.before") : t("changeset.after")}
              </button>
              {entry ? (
                <a
                  class="small"
                  href={`/${getElementTypeSlug(entry.ref.type)}/${entry.ref.id}/history/${entry.ref.version}`}
                >
                  v{entry.ref.version}
                  {!entry.visible && ` (${t("action.deleted")})`}
                </a>
              ) : (
                <small>{t("changeset.not_created")}</small>
              )}
            </div>
          )
        })}
      </div>
      {!objects.value.length && (
        <p class="small mt-2 mb-0">{t("changeset.no_geometry")}</p>
      )}
      <Details {...result} />
    </>
  )
}

const RevisionDiff = ({
  revision,
  preview,
}: {
  revision: Revision
  preview: Signal<DiffPreview | null>
}) => {
  const request = useSignal({ ref: revision })
  const { resource } = useSidebar(request, Service.method.getDiff)

  return (
    <>
      <SidebarResourceBody
        resource={resource}
        notFound={() => <p>{t("browse.not_found.title")}</p>}
      >
        {(result) => (
          <Comparison
            result={result}
            preview={preview}
          />
        )}
      </SidebarResourceBody>
      {(resource.value.tag === "error" || resource.value.tag === "not-found") && (
        <button
          class="btn btn-sm btn-outline-secondary"
          type="button"
          onClick={() => (request.value = { ref: revision })}
        >
          {t("changeset.retry")}
        </button>
      )}
    </>
  )
}

export const ChangesetDiff = ({
  data,
  preview,
}: {
  data: Changeset
  preview: Signal<DiffPreview | null>
}) => {
  const edits = useMemo(
    () =>
      (
        [
          [ElementType.node, data.nodes],
          [ElementType.way, data.ways],
          [ElementType.relation, data.relations],
        ] as const
      ).flatMap(([type, entries]) =>
        entries.map(({ id, version }) => ({ type, id, version })),
      ),
    [data],
  )
  const selected = useSignal(0)
  const revision = edits[selected.value]!
  return (
    <div class="mb-3">
      <select
        class="form-select form-select-sm"
        aria-label={t("changeset.select_edit")}
        value={selected.value}
        onChange={(e) => (selected.value = e.currentTarget.selectedIndex)}
      >
        {edits.map(({ type, id, version }, i) => (
          <option
            key={`${type}/${id}/${version}`}
            value={i}
          >
            {getElementTypeLabel(type)} {id} · v{version}
          </option>
        ))}
      </select>
      <RevisionDiff
        key={`${revision.type}/${revision.id}/${revision.version}`}
        revision={revision}
        preview={preview}
      />
    </div>
  )
}
