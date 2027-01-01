import { suggestTags, Tags } from "@components/tags"
import { TAGS_KEY_MAX_LENGTH, TAGS_LIMIT, TAGS_MAX_SIZE } from "@utils/config"
import { t } from "i18next"
import { useLayoutEffect, useRef, useState } from "preact/hooks"

const TAG_VALUE_MAX_LENGTH = 255

const bindEditor = (form: HTMLFormElement) => {
  const first = form.querySelector<HTMLInputElement>('input[name="tag"]')!
  const list = form.querySelector("datalist")!
  const rows = first.parentElement!
  const add = form.querySelector<HTMLButtonElement>('button[type="button"]')!

  const append = (text: string) => {
    const field = first.cloneNode() as HTMLInputElement
    field.setAttribute(
      "aria-label",
      `${first.getAttribute("aria-label")} ${rows.childElementCount + 1}`,
    )
    field.value = text
    rows.append(field)
    return field
  }
  const raw: Record<string, string> = JSON.parse(form.parentElement!.dataset.tags!)
  first.remove()
  for (const [key, value] of Object.entries(raw)) append(`${key}=${value}`)
  if (!rows.childElementCount) append("")

  const validate = () => {
    const keys = new Set<string>()
    let size = 0
    for (const field of rows.querySelectorAll("input")) {
      // Match the server's NFC checks without rewriting the draft.
      const text = field.value.normalize("NFC")
      field.setCustomValidity("")
      if (!text) continue

      const split = text.indexOf("=")
      const key = text.slice(0, split)
      const value = text.slice(split + 1)
      if (split <= 0 || !key.trim() || !value.trim()) {
        field.setCustomValidity(t("element.tag_invalid"))
        continue
      }
      // Count Unicode code points as the server does. Preserve further '='
      // characters and whitespace in values exactly as typed.
      const keyLength = [...key].length
      const valueLength = [...value].length
      size += keyLength + valueLength
      if (keys.has(key)) field.setCustomValidity(t("element.tag_duplicate"))
      else if (keyLength > TAGS_KEY_MAX_LENGTH || valueLength > TAG_VALUE_MAX_LENGTH)
        field.setCustomValidity(
          t("element.tag_too_long", {
            key_length: TAGS_KEY_MAX_LENGTH,
            value_length: TAG_VALUE_MAX_LENGTH,
          }),
        )
      else if (keys.size >= TAGS_LIMIT || size > TAGS_MAX_SIZE)
        field.setCustomValidity(t("element.tag_limit"))
      keys.add(key)
    }
  }

  const suggest = (event: Event) => {
    const field = event.target
    if (!(field instanceof HTMLInputElement) || field.name !== "tag") return
    list.replaceChildren(
      ...suggestTags(field.value).map((value) => new Option(value, value)),
    )
  }
  rows.addEventListener("focusin", suggest)
  rows.addEventListener("input", (event) => {
    validate()
    suggest(event)
  })
  add.addEventListener("click", () => append("").focus())
  validate()
  rows.querySelector("input")!.focus()
}

export const EditableTags = ({
  path,
  version,
  tags,
}: {
  path: string
  version: bigint
  tags: Record<string, string>
}) => {
  const [editing, setEditing] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const editor = useRef<HTMLDivElement>(null)
  const template = document.querySelector<HTMLTemplateElement>("#element-tag-editor")

  useLayoutEffect(() => {
    const host = editor.current
    if (!host || !template) return
    if (!editing) {
      if (host.firstChild) {
        host.replaceChildren()
        button.current?.focus()
      }
      return
    }

    host.replaceChildren(template.content.cloneNode(true))
    const form = host.querySelector("form")!
    // Keep the native POST on the element URL pending API 0.7 integration.
    form.action = path
    form.querySelector<HTMLInputElement>('input[name="version"]')!.value =
      String(version)
    form.addEventListener("reset", (event) => {
      event.preventDefault()
      setEditing(false)
    })
    bindEditor(form)
  }, [editing, template, path, version])

  // Single-line key=value fields cannot round-trip these tags.
  if (
    !template ||
    Object.entries(tags).some(
      ([key, value]) => /[=\r\n]/.test(key) || /[\r\n]/.test(value),
    )
  )
    return <Tags tags={tags} />

  return (
    <>
      <div class="d-flex align-items-baseline flex-wrap gap-2 mb-2">
        <h5 class="mb-0">{t("browse.tag_details.tags")}</h5>
        <button
          ref={button}
          hidden={editing}
          class="btn btn-link btn-sm p-0"
          type="button"
          onClick={() => setEditing(true)}
        >
          {t("element.tag_edit")}
        </button>
      </div>
      <div
        ref={editor}
        data-tags={JSON.stringify(tags)}
      />
      {!editing && <Tags tags={tags} />}
    </>
  )
}
