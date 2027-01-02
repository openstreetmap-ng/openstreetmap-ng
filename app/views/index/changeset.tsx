import { Time } from "@components/datetime-inputs"
import { ReportButton } from "@components/report"
import { StandardForm } from "@components/standard-form"
import { PageOrder, StandardPagination } from "@components/standard-pagination"
import { Tags } from "@components/tags"
import { UserLink } from "@components/user-link"
import { SidebarContent, SidebarHeader, useSidebar } from "@index/_action-sidebar"
import {
  ElementsListRow,
  ElementsSection,
  getElementTypeLabel,
  getElementTypeSlug,
} from "@index/element"
import { defineRoute } from "@index/router"
import { makeBoundsMinimumSize } from "@map/bounds"
import { type FocusLayerPaint, focusObjects } from "@map/layers/focus-layer"
import {
  type ReadonlySignal,
  type Signal,
  useComputed,
  useSignal,
  useSignalEffect,
} from "@preact/signals"
import {
  type AddCommentResponseValid,
  type DataValid,
  type Data_Element as Element,
  type GetCommentsResponse_CommentValid,
  type GetCommentsResponseValid,
  type GetTagDiffResponse_EditValid,
  Service,
} from "@proto/changeset_pb"
import { ElementType } from "@proto/shared_pb"
import {
  Service as SubscriptionService,
  Target as SubscriptionTarget,
} from "@proto/user_subscription_pb"
import { setPageTitle } from "@runtime/title"
import {
  API_URL,
  CHANGESET_COMMENT_BODY_MAX_LENGTH,
  config,
  isLoggedIn,
} from "@utils/config"
import { useDisposeSignalEffect } from "@utils/dispose-scope"
import type { OSMChangeset } from "@utils/osm-objects"
import { pathParam } from "@utils/path-codecs"
import { t } from "i18next"
import type { Map as MaplibreMap } from "maplibre-gl"
import { showLoginModal } from "../user/login"

const focusPaint: FocusLayerPaint = {
  "fill-opacity": 0,
  "line-color": "#f90",
  "line-opacity": 1,
  "line-width": 3,
}

export const ChangesetStats = ({
  numCreate,
  numModify,
  numDelete,
}: {
  numCreate: number
  numModify: number
  numDelete: number
}) => (
  <div class="changeset-stats">
    {numCreate > 0 && <span class="stat-create">{numCreate}</span>}
    {numModify > 0 && <span class="stat-modify">{numModify}</span>}
    {numDelete > 0 && <span class="stat-delete">{numDelete}</span>}
  </div>
)

const getChangesetElementsTitle = (type: ElementType) => {
  if (type === ElementType.node)
    return (count: string) => t("browse.changeset.node", { count })
  if (type === ElementType.way)
    return (count: string) => t("browse.changeset.way", { count })
  return (count: string) => t("browse.changeset.relation", { count })
}

const ChangesetHeader = ({ data }: { data: DataValid }) => {
  const isOpen = !data.closedAt
  return (
    <div class="changesets-list social-list mb-3">
      <div class="social-entry">
        <p class="header text-muted d-flex justify-content-between">
          <span>
            {data.user ? (
              <UserLink
                user={data.user}
                rel="author"
              />
            ) : (
              t("browse.anonymous")
            )}{" "}
            {isOpen
              ? t("browse.created").toLowerCase()
              : t("browse.closed").toLowerCase()}{" "}
            <Time
              unix={isOpen ? data.createdAt : data.closedAt!}
              relativeStyle="long"
            />
          </span>
          {isOpen && (
            <span
              class="badge open-indicator"
              title={t("changeset.this_changeset_is_state", {
                state: t("changeset.open").toLowerCase(),
              })}
            >
              <i class="bi bi-pencil-square me-1" />
              {t("changeset.open")}
            </span>
          )}
        </p>
        <div class="body">
          <span dangerouslySetInnerHTML={{ __html: data.commentRich }} />
          <ChangesetStats
            numCreate={data.numCreate}
            numModify={data.numModify}
            numDelete={data.numDelete}
          />
        </div>
      </div>
    </div>
  )
}

const SubscriptionForm = ({
  changesetId,
  isSubscribed,
}: {
  changesetId: bigint
  isSubscribed: Signal<boolean>
}) => (
  <StandardForm
    class="col-auto subscription-form"
    method={SubscriptionService.method.update}
    buildRequest={() => ({
      target: SubscriptionTarget.changeset,
      targetId: changesetId,
      isSubscribed: !isSubscribed.value,
    })}
    onSuccess={(_, ctx) => (isSubscribed.value = ctx.request.isSubscribed)}
  >
    <button
      class="btn btn-sm btn-soft"
      type="submit"
    >
      {isSubscribed.value && <i class="bi bi-bookmark-check me-1" />}
      {isSubscribed.value
        ? t("javascripts.changesets.show.unsubscribe")
        : t("javascripts.changesets.show.subscribe")}
    </button>
  </StandardForm>
)

const CommentForm = ({
  changesetId,
  onSuccess,
}: {
  changesetId: bigint
  onSuccess: (result: AddCommentResponseValid) => void
}) => (
  <StandardForm
    class="comment-form mb-2"
    method={Service.method.addComment}
    resetOnSuccess
    buildRequest={({ formData }) => ({
      id: changesetId,
      body: formData.get("body") as string,
    })}
    onSuccess={(result) => onSuccess(result)}
  >
    <div class="mb-3">
      <textarea
        class="form-control"
        name="body"
        rows={4}
        maxLength={CHANGESET_COMMENT_BODY_MAX_LENGTH}
        required
      />
    </div>
    <div class="text-end">
      <button
        class="btn btn-primary"
        type="submit"
      >
        {t("action.comment")}
      </button>
    </div>
  </StandardForm>
)

const ChangesetComment = ({
  comment,
}: {
  comment: GetCommentsResponse_CommentValid
}) => (
  <li class="social-entry">
    <p class="header text-muted">
      <UserLink user={comment.user!} /> {t("action.commented")}{" "}
      <Time
        unix={comment.createdAt}
        relativeStyle="long"
      />
    </p>
    <div
      class="body"
      dangerouslySetInnerHTML={{ __html: comment.bodyRich }}
    />
  </li>
)

const ChangesetFooter = ({ data }: { data: DataValid }) => {
  const changesetIdStr = data.id.toString()
  return (
    <div class="section text-center">
      {data.user && (
        <div class="mb-2">
          {data.prevChangesetId && (
            <>
              <a
                href={`/changeset/${data.prevChangesetId}`}
                rel="prev"
              >
                « {data.prevChangesetId}
              </a>
              <span
                class="mx-1"
                aria-hidden="true"
              >
                ·
              </span>
            </>
          )}
          <a
            href={`/user/${data.user.displayName}`}
            rel="author"
          >
            {data.user.displayName}
          </a>
          {data.nextChangesetId && (
            <>
              <span
                class="mx-1"
                aria-hidden="true"
              >
                ·
              </span>
              <a
                href={`/changeset/${data.nextChangesetId}`}
                rel="next"
              >
                {data.nextChangesetId} »
              </a>
            </>
          )}
        </div>
      )}
      <small>
        <a href={`${API_URL}/api/0.6/changeset/${changesetIdStr}`}>
          {t("browse.changeset.changesetxml")}
        </a>
        <span
          class="mx-1"
          aria-hidden="true"
        >
          ·
        </span>
        <a href={`${API_URL}/api/0.6/changeset/${changesetIdStr}/download`}>
          {t("browse.changeset.osmchangexml")}
        </a>
      </small>
    </div>
  )
}

const ChangesetElementRow = ({
  element,
  type,
}: {
  element: Element
  type: ElementType
}) => {
  const idStr = element.id.toString()
  const typeSlug = ElementType[type] as keyof typeof ElementType
  return (
    <ElementsListRow
      href={`/${typeSlug}/${idStr}`}
      icon={element.icon}
      class={element.visible ? "" : "deleted"}
      title={element.name || idStr}
      meta={
        <>
          <span>{getElementTypeLabel(type)}</span>
          {element.name && <span>{`#${idStr}`}</span>}
          <span
            class="mx-1"
            aria-hidden="true"
          >
            ·
          </span>
          <a
            href={`/${typeSlug}/${idStr}/history/${element.version}`}
          >{`v${element.version}`}</a>
        </>
      }
    />
  )
}

const hasTagChanges = (edit: GetTagDiffResponse_EditValid) =>
  Object.keys(edit.tags).length > 0 || Object.keys(edit.tagsOld).length > 0

const TagDiffRow = ({ edit }: { edit: GetTagDiffResponse_EditValid }) => {
  const { type, id, version } = edit.ref
  const href = `/${getElementTypeSlug(type)}/${id}/history/`
  return (
    <li class="border-top py-2">
      <div class="d-flex flex-wrap align-items-baseline gap-1 mb-1">
        <strong>
          {getElementTypeLabel(type)} #{id}
        </strong>
        {version > 1n && !edit.previousUnavailable && (
          <>
            <a href={href + (version - 1n)}>v{version - 1n}</a>
            <span aria-hidden="true">→</span>
          </>
        )}
        <a href={href + version}>v{version}</a>
        {!edit.visible ? (
          <span class="text-danger">{t("changeset.tag_diff.deleted")}</span>
        ) : version === 1n ? (
          <span class="text-success">{t("changeset.tag_diff.created")}</span>
        ) : null}
      </div>
      {edit.previousUnavailable ? (
        <span class="text-muted">{t("changeset.tag_diff.unavailable")}</span>
      ) : hasTagChanges(edit) ? (
        <Tags
          tags={edit.tags}
          tagsOld={edit.tagsOld}
          diff
        />
      ) : (
        <span class="text-muted">{t("changeset.tag_diff.unchanged")}</span>
      )}
    </li>
  )
}

const ChangesetTagDiff = ({ id }: { id: bigint }) => {
  const open = useSignal(false)
  const hideUnchanged = useSignal(false)
  return (
    <div class="my-3">
      <button
        class="btn btn-outline-secondary btn-sm"
        type="button"
        aria-expanded={open.value}
        onClick={() => (open.value = !open.value)}
      >
        <i
          class="bi bi-file-diff me-1"
          aria-hidden="true"
        />
        {open.value ? t("changeset.tag_diff.close") : t("changeset.tag_diff.open")}
      </button>
      {open.value && (
        <div class="position-relative mt-2">
          <p class="small text-muted mb-2">{t("changeset.tag_diff.explanation")}</p>
          <label class="form-check mb-2">
            <input
              type="checkbox"
              class="form-check-input"
              checked={hideUnchanged.value}
              onChange={(e) => (hideUnchanged.value = e.currentTarget.checked)}
            />
            {t("changeset.tag_diff.hide_unchanged")}
          </label>
          <StandardPagination
            method={Service.method.getTagDiff}
            request={{ id }}
            ariaLabel={t("changeset.tag_diff.navigation")}
            pageOrder={PageOrder.asc}
            small
          >
            {({ edits }) => {
              if (!edits.length) return <p>{t("changeset.tag_diff.empty")}</p>
              const visible = hideUnchanged.value
                ? edits.filter(
                    (edit) => edit.previousUnavailable || hasTagChanges(edit),
                  )
                : edits
              if (!visible.length) return <p>{t("changeset.tag_diff.no_matches")}</p>
              return (
                <ol class="list-unstyled">
                  {visible.map((edit) => (
                    <TagDiffRow
                      key={`${edit.ref.type}-${edit.ref.id}-${edit.ref.version}`}
                      edit={edit}
                    />
                  ))}
                </ol>
              )
            }}
          </StandardPagination>
        </div>
      )}
    </div>
  )
}

const ChangesetSidebar = ({
  map,
  id,
}: {
  map: MaplibreMap
  id: ReadonlySignal<bigint>
}) => {
  const isSubscribed = useSignal(false)
  const preloadedComments = useSignal<GetCommentsResponseValid | null>(null)

  const { resource, data } = useSidebar(
    useComputed(() => ({ id: id.value })),
    Service.method.get,
    (r) => r.changeset,
  )

  // Effect: Sync derived state
  useSignalEffect(() => {
    const r = resource.value
    if (r.tag === "not-found") {
      setPageTitle(t("browse.not_found.title"))
    } else if (r.tag === "ready") {
      const d = r.data
      isSubscribed.value = d.isSubscribed
      setPageTitle(`${t("browse.in_changeset")}: ${d.id}`)
    }
  })

  const refocus = (initial = false) => {
    const d = data.value
    if (!d?.bounds.length) return
    const object: OSMChangeset = {
      type: "changeset",
      id: d.id,
      bounds: d.bounds.map((b) =>
        makeBoundsMinimumSize(map, [b.minLon, b.minLat, b.maxLon, b.maxLat]),
      ),
    }
    focusObjects(map, [object], focusPaint, null, initial ? {} : false)
  }

  // Effect: Map focus
  useDisposeSignalEffect((scope) => {
    if (!data.value?.bounds.length) return

    scope.defer(() => focusObjects(map))
    scope.map(map, "zoomend", () => refocus())
    refocus(true)
  })

  return (
    <SidebarContent
      resource={resource}
      notFound={() =>
        t("browse.not_found.sorry", {
          type: t("browse.in_changeset").toLowerCase(),
          id: id.toString(),
        })
      }
    >
      {(d) => (
        <>
          <div class="section">
            <SidebarHeader class="mb-1">
              <h2 class="sidebar-title">
                {t("browse.in_changeset")}: {d.id}
              </h2>
            </SidebarHeader>

            <ChangesetHeader data={d} />
            <Tags tags={d.tags} />

            {/* Report button */}
            {isLoggedIn && d.user && config.userConfig!.user.id !== d.user.id && (
              <div class="text-end mt-1 me-1">
                <ReportButton
                  class="btn btn-link btn-sm text-muted p-0"
                  reportType="user"
                  reportTypeId={d.user.id}
                  reportAction="user_changeset"
                  reportActionId={d.id}
                >
                  <i class="bi bi-flag small me-1-5" />
                  {t("report.report_object", {
                    object: t("changeset.count", { count: 1 }),
                  })}
                </ReportButton>
              </div>
            )}

            <ChangesetTagDiff
              key={d.id.toString()}
              id={d.id}
            />

            {/* Discussion section */}
            <div class="row g-1 mb-1">
              <div class="col">
                <h4>{t("browse.changeset.discussion")}</h4>
              </div>
              {isLoggedIn && (
                <SubscriptionForm
                  changesetId={d.id}
                  isSubscribed={isSubscribed}
                />
              )}
            </div>

            {/* Comments pagination */}
            <StandardPagination
              method={Service.method.getComments}
              request={{ id: d.id }}
              urlKey="page"
              ariaLabel={t("alt.comments_page_navigation")}
              pageOrder={PageOrder.desc}
              responseSignal={preloadedComments}
              small
            >
              {(page) => (
                <ul class="list-unstyled mb-2">
                  {page.comments.map((comment) => (
                    <ChangesetComment comment={comment} />
                  ))}
                </ul>
              )}
            </StandardPagination>

            {/* Comment form or login prompt */}
            {isLoggedIn ? (
              <CommentForm
                changesetId={d.id}
                onSuccess={(result) => {
                  resource.value = { tag: "ready", data: result.changeset }
                  preloadedComments.value = result.comments
                }}
              />
            ) : (
              <div class="text-center mb-2">
                <button
                  class="btn btn-link"
                  type="button"
                  onClick={showLoginModal}
                >
                  {t("browse.changeset.join_discussion")}
                </button>
              </div>
            )}

            {/* Elements sections */}
            <div class="elements mt-4 mb-1">
              {(
                [
                  ["nodes", ElementType.node],
                  ["ways", ElementType.way],
                  ["relations", ElementType.relation],
                ] as const
              ).map(([key, type]) => (
                <ElementsSection
                  key={key}
                  keyFn={(el) => `${key}-${el.id}-${el.version}`}
                  items={d[key]}
                  title={getChangesetElementsTitle(type)}
                  renderRow={(el) => (
                    <ChangesetElementRow
                      element={el}
                      type={type}
                    />
                  )}
                />
              ))}
            </div>
          </div>

          <ChangesetFooter data={d} />
        </>
      )}
    </SidebarContent>
  )
}

export const ChangesetRoute = defineRoute({
  id: "changeset",
  path: ["/changeset/:id", "/changeset/:id/unsubscribe"],
  params: { id: pathParam.positive() },
  Component: ChangesetSidebar,
})
