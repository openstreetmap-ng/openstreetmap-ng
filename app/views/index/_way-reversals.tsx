import { StandardPagination } from "@components/standard-pagination"
import { useSignal } from "@preact/signals"
import { type GetWayReversalsResponse_Edit, Service } from "@proto/changeset_pb"
import { t } from "i18next"

const Version = ({ id, version }: { id: bigint; version: bigint }) => (
  <a
    href={`/way/${id}/history/${version}`}
    aria-label={t("changeset.way_reversals.version", {
      id: id.toString(),
      version: version.toString(),
    })}
  >
    v{version}
  </a>
)

const Edit = ({ id, version, segment }: GetWayReversalsResponse_Edit) => (
  <li class="list-group-item px-2">
    <div class="fw-medium mb-1">
      {t("javascripts.query.way")} <bdi>#{id}</bdi>
    </div>
    {segment ? (
      (
        [
          [version - 1n, segment.end, segment.start, segment.onewayBefore],
          [version, segment.start, segment.end, segment.onewayAfter],
        ] as const
      ).map(([v, start, end, oneway]) => (
        <div
          key={v.toString()}
          class="d-flex align-items-baseline flex-wrap gap-2"
        >
          <Version
            id={id}
            version={v}
          />
          <bdi dir="ltr">
            #{start} → #{end}
          </bdi>
          {oneway !== undefined && (
            <code
              class="text-body text-break"
              dir="ltr"
            >
              oneway={oneway}
            </code>
          )}
        </div>
      ))
    ) : (
      <>
        <Version
          id={id}
          version={version}
        />{" "}
        {t("changeset.way_reversals.unavailable")}
      </>
    )}
  </li>
)

export const WayReversals = ({ changesetId }: { changesetId: bigint }) => {
  const expandedId = useSignal<bigint | null>(null)
  const onewayOnly = useSignal(false)
  const open = expandedId.value === changesetId

  return (
    <div class="mt-2">
      <button
        type="button"
        class="btn btn-sm btn-soft"
        aria-expanded={open}
        onClick={() => (expandedId.value = open ? null : changesetId)}
      >
        <i
          class={`bi ${open ? "bi-chevron-up" : "bi-chevron-down"} me-1`}
          aria-hidden="true"
        />
        {t("changeset.way_reversals.title")}
      </button>
      {open && (
        <div class="small mt-2">
          <p class="text-body-secondary mb-2">
            {t("changeset.way_reversals.description")}
          </p>
          <label class="form-check mb-2">
            <input
              type="checkbox"
              class="form-check-input"
              autoComplete="off"
              checked={onewayOnly.value}
              onChange={(e) => (onewayOnly.value = e.currentTarget.checked)}
            />
            {t("changeset.way_reversals.oneway_only")}
          </label>
          <StandardPagination
            method={Service.method.getWayReversals}
            request={{ id: changesetId, onewayOnly: onewayOnly.value }}
            ariaLabel={t("changeset.way_reversals.navigation")}
            small
          >
            {({ edits }) =>
              edits.length ? (
                <ul class="list-group mb-2">
                  {edits.map((edit) => (
                    <Edit
                      key={`${edit.id}-${edit.version}`}
                      {...edit}
                    />
                  ))}
                </ul>
              ) : (
                <output>{t("changeset.way_reversals.empty")}</output>
              )
            }
          </StandardPagination>
        </div>
      )}
    </div>
  )
}
