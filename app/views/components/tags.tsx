import { useSignal } from "@preact/signals"
import { memoize } from "@std/cache/memoize"
import { union } from "@std/collections/union"
import { CHANGESET_COMMENT_BODY_MAX_LENGTH, primaryLanguage } from "@utils/config"
import { useDisposeEffect } from "@utils/dispose-scope"
import { useRef } from "preact/hooks"
import { getWikiData } from "./tags.macro" with { type: "macro" }

const { localeSets, wikiPages: WIKI_PAGES } = getWikiData()

const LOCALE_SETS = memoize((index: number) => new Set(localeSets[index]))

// Wiki locale prefix: "zh-hans" -> "Zh-Hans:"
const localeWikiPrefix = (locale: string) =>
  `${locale
    .split("-")
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("-")}:`

// Use "" for English
const USER_LOCALES =
  primaryLanguage === "en"
    ? [{ code: "", prefix: "" }]
    : [
        { code: primaryLanguage, prefix: localeWikiPrefix(primaryLanguage) },
        { code: "", prefix: "" },
      ]

const URL_KEY_PARTS = new Set(["host", "website", "url", "source", "image"])
const URL_RE = /^https?:\/\//i
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const WIKI_ID_RE = /^[Qq][1-9]\d*$/
const WIKI_LANG_RE = /^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8})?$/
const WIKI_LANG_VALUE_RE = /^([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{1,8})?):(.+)$/
const WIKIMEDIA_ENTRY_RE = /^(?:file|category):/i
const MAX_VALUE_PARTS = 10

// ============================================================
// Validation
// ============================================================

const isUrlString = (s: string) => URL_RE.test(s)
const isEmailString = (s: string) => s.length <= 254 && EMAIL_RE.test(s)
const isColorValid = (s: string) => CSS.supports("color", s)
const isWikiId = (s: string) => s.length >= 2 && WIKI_ID_RE.test(s)
const isWikimediaEntry = (s: string) => WIKIMEDIA_ENTRY_RE.test(s)

let phoneLibPromise: Promise<typeof import("libphonenumber-js/min")> | undefined

// ============================================================
// Wiki Links
// ============================================================

const getWikiUrl = (key: string, value: string | null) => {
  const localeSetIndex = WIKI_PAGES[key]?.[value ?? "*"]
  if (localeSetIndex === undefined) return null

  const availableLocales = LOCALE_SETS(localeSetIndex)
  for (const { code, prefix } of USER_LOCALES) {
    if (availableLocales.has(code)) {
      const page =
        value !== null
          ? `Tag:${encodeURIComponent(key)}=${encodeURIComponent(value)}`
          : `Key:${encodeURIComponent(key)}`
      return `https://wiki.openstreetmap.org/wiki/${prefix}${page}`
    }
  }
  return null
}

// ============================================================
// Components
// ============================================================

const PhoneLink = ({ text }: { text: string }) => {
  const uri = useSignal<string | null>(null)

  useDisposeEffect(
    (scope) => {
      uri.value = null

      phoneLibPromise ??= import("libphonenumber-js/min")
      void phoneLibPromise.then(({ parsePhoneNumberFromString }) => {
        scope.signal.throwIfAborted()
        const phone = parsePhoneNumberFromString(text)
        if (phone?.isValid()) uri.value = phone.getURI()
      })
    },
    [text],
  )

  return uri.value ? (
    <a
      class="tag-value"
      href={uri.value}
      rel="noopener"
    >
      {text}
    </a>
  ) : (
    <span class="tag-value">{text}</span>
  )
}

const WikipediaLink = ({ keyParts, text }: { keyParts: string[]; text: string }) => {
  let lang = "en"
  for (const part of keyParts) {
    if (WIKI_LANG_RE.test(part)) {
      lang = part
      break
    }
  }

  let title = text
  const match = WIKI_LANG_VALUE_RE.exec(text)
  if (match) {
    lang = match[1]!
    title = match[2]!
  }

  return (
    <a
      class="tag-value"
      href={`https://${lang}.wikipedia.org/wiki/${encodeURIComponent(title)}`}
      rel="noopener"
    >
      {text}
    </a>
  )
}

const TagValue = ({ tagKey, text }: { tagKey: string; text: string }) => {
  const keyParts = tagKey.split(":")

  // Dispatch by key part (ordered by cost: cheap first)
  for (const part of keyParts) {
    // URL-like keys
    if (URL_KEY_PARTS.has(part) && isUrlString(text)) {
      return (
        <a
          class="tag-value"
          href={text}
          rel="noopener nofollow"
        >
          {text}
        </a>
      )
    }
    // Color
    if (part === "colour" && isColorValid(text)) {
      return (
        <span class="tag-value">
          <span
            class="color-preview"
            style={{ background: text }}
          />
          {text}
        </span>
      )
    }
    // Email
    if (part === "email" && isEmailString(text)) {
      return (
        <a
          class="tag-value"
          href={`mailto:${text}`}
          rel="noopener"
        >
          {text}
        </a>
      )
    }
    // Phone/Fax
    if (part === "phone" || part === "fax") {
      return <PhoneLink text={text} />
    }
    // Wikidata
    if (part === "wikidata" && isWikiId(text)) {
      return (
        <a
          class="tag-value"
          href={`https://www.wikidata.org/entity/${text}`}
          rel="noopener"
        >
          {text}
        </a>
      )
    }
    // Wikimedia Commons
    if (part === "wikimedia_commons" && isWikimediaEntry(text)) {
      return (
        <a
          class="tag-value"
          href={`https://commons.wikimedia.org/wiki/${encodeURIComponent(text)}`}
          rel="noopener"
        >
          {text}
        </a>
      )
    }
    // Wikipedia (special: URL first, then lang-aware link)
    if (part === "wikipedia") {
      if (isUrlString(text)) {
        return (
          <a
            class="tag-value"
            href={text}
            rel="noopener nofollow"
          >
            {text}
          </a>
        )
      }
      return (
        <WikipediaLink
          keyParts={keyParts}
          text={text}
        />
      )
    }
  }

  // Fallback: wiki link for value, or plain text
  const wikiUrl = getWikiUrl(tagKey, text)
  if (wikiUrl) {
    return (
      <a
        class="tag-value"
        href={wikiUrl}
        rel="noopener"
      >
        {text}
      </a>
    )
  }
  return <span class="tag-value">{text}</span>
}

const TagKey = ({ tagKey }: { tagKey: string }) => {
  const wikiUrl = getWikiUrl(tagKey, null)
  return wikiUrl ? (
    <a
      class="tag-value"
      href={wikiUrl}
      rel="noopener"
    >
      {tagKey}
    </a>
  ) : (
    <span class="tag-value">{tagKey}</span>
  )
}

const TagValues = ({
  tagKey,
  value,
  class: className = "tag-values",
}: {
  tagKey: string
  value: string
  class?: string
}) => (
  <div class={className}>
    {value
      .split(";")
      .slice(0, MAX_VALUE_PARTS)
      .map((part) => {
        const trimmed = part.trim()
        return trimmed ? (
          <TagValue
            tagKey={tagKey}
            text={trimmed}
          />
        ) : null
      })}
  </div>
)

interface DiffRow {
  key: string
  value: string
  oldValue: string | undefined
  status: "added" | "modified" | "deleted" | undefined // undefined = unchanged
}

const TagRow = ({
  tagKey,
  value,
  oldValue,
  status,
}: {
  tagKey: string
  value: string
  oldValue: string | undefined
  status: DiffRow["status"]
}) => (
  <tr data-status={status}>
    <td>
      <TagKey tagKey={tagKey} />
    </td>
    <td>
      {status === "modified" ? (
        <div>
          <TagValues
            tagKey={tagKey}
            value={value}
          />
          <TagValues
            tagKey={tagKey}
            value={oldValue!}
            class="tag-previous"
          />
        </div>
      ) : (
        <TagValues
          tagKey={tagKey}
          value={value}
        />
      )}
    </td>
  </tr>
)

const computeDiffRows = (
  tags: Record<string, string>,
  tagsOld: Record<string, string> | undefined,
  diff: boolean,
) => {
  const rows: DiffRow[] = []
  const deleted: DiffRow[] = []
  const allKeys = union(Object.keys(tags), Object.keys(tagsOld ?? {})).sort((a, b) =>
    a.localeCompare(b),
  )

  for (const key of allKeys) {
    const value = tags[key]
    const oldValue = tagsOld?.[key]

    if (value !== undefined) {
      let status: DiffRow["status"]
      if (diff && tagsOld) {
        if (oldValue === undefined) status = "added"
        else if (oldValue !== value) status = "modified"
      }
      rows.push({
        key,
        value,
        oldValue: status === "modified" ? oldValue : undefined,
        status,
      })
    } else if (diff && oldValue !== undefined) {
      deleted.push({ key, value: oldValue, oldValue: undefined, status: "deleted" })
    }
  }
  return [...rows, ...deleted]
}

const TAGS_LIMIT = 600
const TAGS_MAX_SIZE = 65_536
const TAGS_KEY_MAX_LENGTH = 63
const TAGS_VALUE_MAX_LENGTH = 255

export const formatTagsAsLines = (tags: Record<string, string>) =>
  Object.keys(tags)
    .sort((a, b) => a.localeCompare(b))
    .map((key) => `${key}=${tags[key]}`)
    .join("\n")

export const parseTagsFromAttribute = (raw: string | undefined): Record<string, string> => {
  if (!raw) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
    const result: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string") result[key] = value
    }
    return result
  } catch {
    return {}
  }
}

export const parseTagLines = (
  rawText: string,
): { tags: Record<string, string>; error: string | null } => {
  const normalized = rawText.replaceAll("\r\n", "\n").replaceAll("\r", "\n")
  const parsed: Record<string, string> = {}
  let totalSize = 0
  let count = 0

  const lines = normalized.split("\n")
  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!
    if (!rawLine.trim()) continue

    const lineNo = i + 1
    const sepIndex = rawLine.indexOf("=")
    if (sepIndex === -1) {
      return { tags: {}, error: `Line ${lineNo}: expected key=value` }
    }

    const key = rawLine.slice(0, sepIndex).normalize("NFC").trim()
    const value = rawLine.slice(sepIndex + 1).normalize("NFC").trim()

    if (!key) {
      return { tags: {}, error: `Line ${lineNo}: tag key cannot be empty` }
    }
    if (key.length > TAGS_KEY_MAX_LENGTH) {
      return {
        tags: {},
        error: `Line ${lineNo}: tag key exceeds ${TAGS_KEY_MAX_LENGTH} characters`,
      }
    }
    if (!value) {
      return { tags: {}, error: `Line ${lineNo}: tag value for '${key}' cannot be empty` }
    }
    if (value.length > TAGS_VALUE_MAX_LENGTH) {
      return {
        tags: {},
        error: `Line ${lineNo}: tag value for '${key}' exceeds ${TAGS_VALUE_MAX_LENGTH} characters`,
      }
    }
    if (Object.hasOwn(parsed, key)) {
      return { tags: {}, error: `Line ${lineNo}: duplicate tag key '${key}'` }
    }

    parsed[key] = value
    count += 1
    if (count > TAGS_LIMIT) {
      return { tags: {}, error: `Cannot have more than ${TAGS_LIMIT} tags` }
    }

    totalSize += key.length + value.length
    if (totalSize > TAGS_MAX_SIZE) {
      return { tags: {}, error: "Tags size cannot exceed 64 KiB" }
    }
  }

  return { tags: parsed, error: null }
}

export const hasTagChanges = (
  oldTags: Record<string, string>,
  newTags: Record<string, string>,
) => {
  const oldKeys = Object.keys(oldTags)
  const newKeys = Object.keys(newTags)
  if (oldKeys.length !== newKeys.length) return true
  for (const key of newKeys) {
    if (!Object.hasOwn(oldTags, key) || oldTags[key] !== newTags[key]) return true
  }
  return false
}

export const Tags = ({
  tags,
  tagsOld,
  diff = false,
  editable = false,
  formAction,
  elementVersion,
}: {
  tags: Record<string, string>
  tagsOld?: Record<string, string>
  diff?: boolean
  editable?: boolean
  formAction?: string
  elementVersion?: bigint
}) => {
  const rows = computeDiffRows(tags, tagsOld, diff)
  const containerRef = useRef<HTMLDivElement>(null)
  const isEditing = useSignal(false)
  const draftText = useSignal("")
  const comment = useSignal("")
  const error = useSignal<string | null>(null)

  if (!rows.length && !editable) return null

  const encodedTags = JSON.stringify(tags)

  const handleEditClick = () => {
    const rawAttr = containerRef.current?.dataset.tags
    const sourceTags = rawAttr !== undefined ? parseTagsFromAttribute(rawAttr) : tags
    draftText.value = formatTagsAsLines(sourceTags)
    comment.value = ""
    error.value = null
    isEditing.value = true
  }

  const handleDiscardClick = () => {
    isEditing.value = false
    draftText.value = ""
    comment.value = ""
    error.value = null
  }

  const handleSubmit = (e: SubmitEvent) => {
    const trimmedComment = comment.value.trim()
    if (!trimmedComment) {
      e.preventDefault()
      error.value = "Changeset comment is required"
      return
    }
    if (trimmedComment.length > CHANGESET_COMMENT_BODY_MAX_LENGTH) {
      e.preventDefault()
      error.value = `Changeset comment cannot exceed ${CHANGESET_COMMENT_BODY_MAX_LENGTH} characters`
      return
    }

    const parsed = parseTagLines(draftText.value)
    if (parsed.error) {
      e.preventDefault()
      error.value = parsed.error
      return
    }

    if (!hasTagChanges(tags, parsed.tags)) {
      e.preventDefault()
      error.value = "No tag changes to submit"
      return
    }

    error.value = null
  }

  const textareaRows = Math.max(4, Math.min(16, rows.length + 2))

  return (
    <div
      ref={containerRef}
      class="tags-section"
      data-tags={encodedTags}
    >
      {editable && (
        <div class="tags-header d-flex align-items-center justify-content-between mb-1">
          <h4 class="mb-0">Tags</h4>
          {!isEditing.value && (
            <button
              class="btn btn-link btn-sm p-0"
              type="button"
              onClick={handleEditClick}
            >
              Edit text
            </button>
          )}
        </div>
      )}

      {editable && isEditing.value ? (
        <form
          class="tags-editor-form"
          method="post"
          action={formAction}
          onSubmit={handleSubmit}
        >
          {elementVersion !== undefined && (
            <input
              type="hidden"
              name="version"
              value={elementVersion.toString()}
            />
          )}
          <textarea
            class="form-control font-monospace tags-editor-textarea mb-2"
            name="tags"
            rows={textareaRows}
            aria-label="Edit tags as key=value lines"
            value={draftText.value}
            onInput={(e) => {
              draftText.value = e.currentTarget.value
              if (error.value) error.value = null
            }}
          />
          {error.value && (
            <div
              class="alert alert-danger py-1 px-2 mb-2 small"
              role="alert"
            >
              {error.value}
            </div>
          )}
          <input
            class="form-control form-control-sm mb-2"
            type="text"
            name="comment"
            placeholder="Comment"
            aria-label="Comment"
            maxLength={CHANGESET_COMMENT_BODY_MAX_LENGTH}
            required
            value={comment.value}
            onInput={(e) => {
              comment.value = e.currentTarget.value
              if (error.value) error.value = null
            }}
          />
          <div class="d-flex justify-content-end gap-2">
            <button
              class="btn btn-secondary btn-sm"
              type="button"
              onClick={handleDiscardClick}
            >
              Discard
            </button>
            <button
              class="btn btn-primary btn-sm"
              type="submit"
            >
              Submit
            </button>
          </div>
        </form>
      ) : (
        rows.length > 0 && (
          <div class="tags">
            <table class="table table-sm">
              <tbody dir="auto">
                {rows.map((row) => (
                  <TagRow
                    key={row.key}
                    tagKey={row.key}
                    value={row.value}
                    oldValue={row.oldValue}
                    status={row.status}
                  />
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  )
}
