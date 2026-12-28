import { RemoteEditButton } from "@index/remote-edit"
import {
  routerCtx,
  routerRemoteEditTarget,
  routerRemoveQueryParam,
  routerRoute,
} from "@index/router"
import { computed, useSignalEffect } from "@preact/signals"
import { assertNever } from "@std/assert/unstable-never"
import { isLoggedIn } from "@utils/config"
import { useDisposeEffect, useDisposeSignalEffect } from "@utils/dispose-scope"
import { type Editor, preferredEditorStorage } from "@utils/local-storage"
import { qsEncode } from "@utils/query-string"
import { Collapse, Dropdown, Tooltip } from "bootstrap"
import { t } from "i18next"
import { render } from "preact"
import { useEffect, useRef } from "preact/hooks"
import { currentHash, currentMapState, editDisabled } from "./navbar-left-state"

const buildEditHref = (editor: Editor) => {
  const params: Record<string, string> = { editor }
  const target = routerRemoteEditTarget.value
  if (target) params[target.type] = target.id.toString()
  return `/edit${qsEncode(params)}${currentHash.value}`
}

const getEditorImage = (editor: Editor) => {
  switch (editor) {
    case "id":
      return { src: "/static/img/brand/id.webp", name: "iD", darkInvert: true }
    case "rapid":
      return { src: "/static/img/brand/rapid.webp", name: "Rapid", darkInvert: false }
    case "remote":
      return { src: "/static/img/brand/josm.webp", name: "JOSM", darkInvert: false }
    default:
      assertNever(editor)
  }
}

const EditorImg = ({
  editor,
  variant,
}: {
  editor: Editor
  variant: "primary" | "dropdown"
}) => {
  const { src, name, darkInvert } = getEditorImage(editor)

  return (
    <img
      class={darkInvert ? "dark-filter-invert" : undefined}
      src={src}
      alt={t("alt.logo", { name })}
      loading={variant === "dropdown" ? "lazy" : undefined}
    />
  )
}

const showEditHelp = computed(
  () =>
    isLoggedIn &&
    routerRoute.value !== null &&
    routerCtx.value.queryParams.edit_help?.at(-1) === "1",
)

const NavbarLeft = () => {
  const editRef = useRef<HTMLAnchorElement>(null)
  const dropdownRootRef = useRef<HTMLDivElement>(null)
  const dropdownToggleRef = useRef<HTMLButtonElement>(null)
  const dropdownRef = useRef<Dropdown>(null)
  const tooltipRef = useRef<Tooltip>(null)
  const rememberChoiceRef = useRef<HTMLInputElement>(null)

  // Effect: initialize dropdown
  useEffect(() => {
    dropdownRef.current = new Dropdown(dropdownToggleRef.current!, {
      autoClose: "outside",
    })
    return () => dropdownRef.current!.dispose()
  }, [])

  // Effect: initialize tooltip
  useEffect(() => {
    const tooltip = new Tooltip(dropdownRootRef.current!, {
      title: t("javascripts.site.edit_disabled_tooltip"),
      placement: "bottom",
    })
    tooltip.disable()
    tooltipRef.current = tooltip
    return () => tooltip.dispose()
  }, [])

  // Effect: hide dropdown when edit is disabled
  useSignalEffect(() => {
    if (!editDisabled.value) return

    const toggle = dropdownToggleRef.current!
    const prevDisabled = toggle.disabled
    if (prevDisabled) toggle.disabled = false
    dropdownRef.current!.hide()
    if (prevDisabled) toggle.disabled = true
  })

  // Effect: uncheck "remember my choice" when dropdown closes
  useDisposeEffect((scope) => {
    scope.dom(dropdownRootRef.current!, "hidden.bs.dropdown", () => {
      const checkbox = rememberChoiceRef.current
      if (checkbox) checkbox.checked = false
    })
  }, [])

  // Keep the zoom hint from covering the tutorial.
  useSignalEffect(() => {
    const tooltip = tooltipRef.current!
    if (editDisabled.value && !showEditHelp.value) {
      tooltip.enable()
    } else {
      tooltip.disable()
      tooltip.hide()
    }
  })

  useDisposeSignalEffect((scope) => {
    if (!showEditHelp.value) return

    const edit = editRef.current!
    const tooltip = new Tooltip(edit, {
      title: t("javascripts.edit_help"),
      placement: "bottom",
      // A sideways fallback would cover the adjacent editor dropdown.
      fallbackPlacements: ["top"],
      trigger: "manual",
      animation: false,
    })
    const dismiss = () => routerRemoveQueryParam("edit_help")
    scope.dom(document.body, "click", dismiss)
    scope.dom(document, "keydown", (e) => {
      if (e.key === "Escape") dismiss()
    })

    // On small screens wait for the Edit button to be visible before positioning.
    const panel = edit.closest<HTMLElement>(".navbar-collapse")!
    const transitioning = panel.classList.contains("collapsing")
    if (transitioning || getComputedStyle(panel).display === "none") {
      const collapse = Collapse.getOrCreateInstance(panel, { toggle: false })
      scope.dom(panel, "shown.bs.collapse", () => tooltip.show(), { once: true })
      const expand = () => {
        // Bootstrap ignores hide() during expansion. Finish a pending dismissal
        // only if the user hasn't already started a new tutorial.
        panel.addEventListener(
          "shown.bs.collapse",
          () => {
            if (scope.signal.aborted && !showEditHelp.peek()) collapse.hide()
          },
          { once: true },
        )
        collapse.show()
      }
      if (transitioning) {
        scope.dom(panel, "hidden.bs.collapse", expand, { once: true })
      } else expand()
      scope.defer(() => {
        if (!panel.querySelector(".dropdown-menu.show")) collapse.hide()
      })
    } else {
      tooltip.show()
    }

    return () => {
      tooltip.hide()
      tooltip.dispose()
    }
  })

  const onSelectEditor = (editor: Editor) => {
    if (rememberChoiceRef.current!.checked) {
      preferredEditorStorage.value = editor
    }
    dropdownRef.current!.hide()
  }

  const disabled = editDisabled.value
  return (
    <>
      <div
        class={`btn-group edit-group flex-grow-1 ${disabled ? "disabled" : ""}`}
        aria-disabled={disabled}
        ref={dropdownRootRef}
      >
        <a
          ref={editRef}
          class={`btn edit-link default ${disabled ? "disabled" : ""}`}
          href={!disabled ? buildEditHref(preferredEditorStorage.value) : undefined}
          aria-disabled={disabled}
          tabIndex={disabled ? -1 : undefined}
        >
          {t("layouts.edit")}
          <EditorImg
            editor={preferredEditorStorage.value}
            variant="primary"
          />
        </a>

        <button
          class="btn dropdown-toggle dropdown-toggle-split"
          type="button"
          data-bs-toggle="dropdown"
          data-bs-auto-close="outside"
          aria-expanded="false"
          aria-label={t("editor.toggle_editor_selection")}
          disabled={disabled}
          ref={dropdownToggleRef}
        />

        <div class="dropdown-menu dropdown-menu-green">
          {disabled || (
            <>
              <a
                class="dropdown-item edit-link"
                href={buildEditHref("id")}
                onClick={() => onSelectEditor("id")}
              >
                <EditorImg
                  editor="id"
                  variant="dropdown"
                />
                {t("layouts.edit_with", { editor: t("editor.id.description") })}
              </a>

              <a
                class="dropdown-item edit-link"
                href={buildEditHref("rapid")}
                onClick={() => onSelectEditor("rapid")}
              >
                <EditorImg
                  editor="rapid"
                  variant="dropdown"
                />
                {t("layouts.edit_with", { editor: t("editor.rapid.name") })}
              </a>

              <RemoteEditButton
                class="dropdown-item edit-link"
                onBeforeOpen={() => onSelectEditor("remote")}
                state={currentMapState}
              >
                <EditorImg
                  editor="remote"
                  variant="dropdown"
                />
                {t("layouts.edit_with", { editor: t("editor.remote.description") })}
              </RemoteEditButton>

              <hr class="dropdown-divider" />

              <div class="form-check mx-3">
                <label class="form-check-label">
                  <input
                    class="form-check-input"
                    type="checkbox"
                    name="remember-choice"
                    ref={rememberChoiceRef}
                  />
                  {t("action.remember_my_choice")}
                </label>
              </div>
            </>
          )}
        </div>
        <output class="visually-hidden">
          {showEditHelp.value && t("javascripts.edit_help")}
        </output>
      </div>

      <a
        class="btn"
        href={`/history${currentHash.value}`}
      >
        {t("layouts.history")}
      </a>

      <a
        class="btn"
        href={`/export${currentHash.value}`}
      >
        {t("site.export.title")}
      </a>
    </>
  )
}

const navbarLeftRoot = document.getElementById("NavbarLeft")
if (navbarLeftRoot) render(<NavbarLeft />, navbarLeftRoot)
