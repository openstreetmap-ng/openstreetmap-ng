import { batch, useSignal } from "@preact/signals"
import { type GetPageResponse_SummaryValid, Service } from "@proto/message_pb"
import { useDisposeLayoutEffect } from "@utils/dispose-scope"
import { rpcUnary } from "@utils/rpc"
import { useRef } from "preact/hooks"
import { changeUnreadMessagesBadge } from "../navbar/navbar"

type Row = Pick<GetPageResponse_SummaryValid, "id" | "unread">

export const useInboxSelection = (inbox: boolean, onRead: (id: bigint) => void) => {
  // Keep IDs and last known unread state, never subjects or bodies from other pages.
  const selected = useSignal(new Map<bigint, boolean>())
  const busy = useSignal(false)
  const failed = useSignal(false)
  const anchorRef = useRef<bigint | null>(null)
  const lifetimeRef = useRef<{ signal: AbortSignal; inbox: boolean } | null>(null)
  // A cancelled queue can still have one read awaiting confirmation.
  const pendingRef = useRef(new Map<AbortSignal, bigint>())

  const clear = () => {
    selected.value = new Map()
    anchorRef.current = null
    failed.value = false
  }

  useDisposeLayoutEffect(
    (scope) => {
      lifetimeRef.current = { signal: scope.signal, inbox }
      busy.value = false
      clear()
    },
    [inbox],
  )

  const select = (rows: readonly Row[], checked: boolean) => {
    if (busy.peek()) return
    const next = new Map(selected.peek())
    for (const row of rows) {
      if (checked) next.set(row.id, row.unread)
      else next.delete(row.id)
    }
    anchorRef.current = null
    failed.value = false
    selected.value = next
  }

  const toggle = (rows: readonly Row[], id: bigint, range: boolean) => {
    if (busy.peek()) return
    const index = rows.findIndex((row) => row.id === id)
    const start = range ? rows.findIndex((row) => row.id === anchorRef.current) : -1
    if (index === -1) return
    const first = start === -1 ? index : start
    select(
      rows.slice(Math.min(first, index), Math.max(first, index) + 1),
      !selected.peek().has(id),
    )
    anchorRef.current = rows[first]!.id
  }

  const sync = (id: bigint, unread?: boolean) => {
    // A newer explicit unread must outlive earlier reads, even across pages.
    if (unread) {
      for (const [signal, pendingId] of pendingRef.current) {
        if (pendingId === id) pendingRef.current.delete(signal)
      }
    }
    if (!selected.peek().has(id)) return
    const next = new Map(selected.peek())
    if (unread === undefined) next.delete(id)
    else next.set(id, unread)
    selected.value = next
    if (!next.size) failed.value = false
  }

  const onPage = (rows: readonly Row[]) => {
    anchorRef.current = null
    const next = new Map(selected.peek())
    for (const row of rows) {
      if (next.has(row.id)) next.set(row.id, row.unread)
    }
    selected.value = next
  }

  const markRead = async () => {
    const { signal } = lifetimeRef.current!
    const isAborted = () => signal.aborted
    if (busy.peek() || isAborted()) return
    busy.value = true
    failed.value = false
    anchorRef.current = null
    try {
      // Stop at the first failure. Only failed and unsent items remain for retry.
      for (const id of selected.peek().keys()) {
        if (isAborted()) return
        if (selected.peek().get(id)) {
          pendingRef.current.set(signal, id)
          // oxlint-disable-next-line no-await-in-loop -- stop before sending the next mutation on failure
          const { updated } = await rpcUnary(Service.method.updateReadState)({
            id,
            read: true,
          })
          const current = lifetimeRef.current!
          if (current.signal.aborted) return
          const stillApplies = pendingRef.current.delete(signal)
          batch(() => {
            if (updated) changeUnreadMessagesBadge(-1)
            if (current.inbox && stillApplies) onRead(id)
          })
          // After a switch, keep the new checkboxes and stop the old queue.
          if (isAborted()) return
        }
        sync(id)
      }
    } catch {
      if (!isAborted()) failed.value = true
    } finally {
      pendingRef.current.delete(signal)
      if (!isAborted()) busy.value = false
    }
  }

  return { selected, busy, failed, clear, select, toggle, sync, onPage, markRead }
}
