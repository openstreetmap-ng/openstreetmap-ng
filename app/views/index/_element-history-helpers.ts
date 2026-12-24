type Revision = {
  ref: { version: bigint }
  visible: boolean
  tags: Record<string, string>
}

// GetHistory lists one element's versions newest first. A, A, B, A matches
// the second A to the fourth, skipping revisions where the tags stayed put.
export const findTagMatches = (elements: readonly Revision[]) => {
  const matches = new Map<bigint, bigint>()
  const nextVersionByTags = new Map<string, bigint>()
  let newer: bigint | undefined

  for (const { ref, visible, tags } of elements) {
    const { version } = ref
    // Never infer a change across a missing or deleted version.
    if (!visible || (newer !== undefined && newer !== version + 1n)) {
      nextVersionByTags.clear()
    }
    newer = version
    if (!visible) continue

    // Key order is immaterial. JSON preserves boundaries even for punctuation in tags.
    const key = JSON.stringify(tags, Object.keys(tags).sort())
    const match = nextVersionByTags.get(key)
    if (match !== undefined && match > version + 1n) matches.set(match, version)
    nextVersionByTags.set(key, version)
  }

  return matches
}
