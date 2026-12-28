import { REQUEST_PAYLOAD_MAX_SIZE } from "@utils/config"
import { t } from "i18next"
import type { TargetedEvent } from "preact"

export const submitImageUpload = ({
  currentTarget,
}: TargetedEvent<HTMLInputElement>) => {
  if (!currentTarget.files!.length) return
  currentTarget.form!.requestSubmit()
  // StandardForm has taken its snapshot. Allow the same file to be retried.
  currentTarget.value = ""
}

export const imageUploadBytes = async (formData: FormData, name: string) => {
  const file = formData.get(name) as File
  // Only the empty placeholder from an explicit reset selects a preset or removal.
  if (!file.size) {
    if (file.name) throw new Error(t("validation.invalid_image"))
    return new Uint8Array()
  }

  // The smaller avatar and background limits apply after WebP conversion.
  if (file.size > REQUEST_PAYLOAD_MAX_SIZE)
    throw new Error(t("validation.image_too_large"))

  try {
    return new Uint8Array(await file.arrayBuffer())
  } catch {
    throw new Error(t("validation.invalid_image"))
  }
}
