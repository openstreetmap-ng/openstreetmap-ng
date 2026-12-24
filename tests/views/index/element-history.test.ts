import { expect, test } from "bun:test"
import { findTagMatches } from "../../../app/views/index/_element-history-helpers"

const entry = (version: bigint, tags: Record<string, string>, visible = true) => ({
  ref: { version },
  tags,
  visible,
})

const cafe = { amenity: "cafe", name: "Coffee" }
const bar = { amenity: "bar" }

test("links the first revision of a return to the last revision before the change", () => {
  const page = [
    entry(6n, cafe),
    entry(5n, { name: "Coffee", amenity: "cafe" }),
    entry(4n, bar),
    entry(3n, { name: "Coffee" }),
    entry(2n, cafe),
    entry(1n, cafe),
  ]
  expect([...findTagMatches(page)]).toEqual([[5n, 2n]])
})

test("each repeated change links to the closest earlier match", () => {
  const page = [entry(4n, cafe), entry(3n, bar), entry(2n, cafe), entry(1n, bar)]
  expect(findTagMatches(page)).toEqual(
    new Map([
      [4n, 2n],
      [3n, 1n],
    ]),
  )
})

test("empty tag sets can match without loss of version precision", () => {
  const v = 9007199254740993n
  const page = [entry(v + 2n, {}), entry(v + 1n, cafe), entry(v, {})]
  expect([...findTagMatches(page)]).toEqual([[v + 2n, v]])
})

test("requires the entire tag map to match, even for punctuation in values", () => {
  expect(
    findTagMatches([
      entry(3n, cafe),
      entry(2n, bar),
      entry(1n, { ...cafe, level: "1" }),
    ]).size,
  ).toBe(0)
  const page = [
    entry(3n, { a: "b;c=d" }),
    entry(2n, bar),
    entry(1n, { a: "b", c: "d" }),
  ]
  expect(findTagMatches(page).size).toBe(0)
})

test("does not cross missing or deleted revisions, or treat deletion as empty tags", () => {
  expect(findTagMatches([entry(4n, cafe), entry(3n, bar), entry(1n, cafe)]).size).toBe(
    0,
  )
  const page = [
    entry(5n, {}),
    entry(4n, cafe),
    entry(3n, {}, false),
    entry(2n, cafe),
    entry(1n, {}),
  ]
  expect(findTagMatches(page).size).toBe(0)
})

test("unchanged tags and short pages have no matches", () => {
  expect(findTagMatches([]).size).toBe(0)
  expect(findTagMatches([entry(3n, cafe), entry(2n, cafe), entry(1n, cafe)]).size).toBe(
    0,
  )
})
