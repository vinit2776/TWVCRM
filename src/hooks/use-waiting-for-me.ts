"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import { onApprovalChanged } from "@/lib/approval-events";
import { isLate, type WaitingForMe, type WaitingItem } from "@/lib/waiting-for-me-types";

/**
 * One shared copy of "what is waiting for me", so the header button, the
 * sidebar, the phone tab and the approvals page all show the same number from
 * one request instead of each asking on its own.
 *
 * Refreshes every three minutes, when the tab regains focus, and whenever any
 * screen records an approve or reject (approval:changed).
 */
const POLL_MS = 3 * 60 * 1000;

type State = { data: WaitingForMe | null; loading: boolean };

let state: State = { data: null, loading: false };
const listeners = new Set<() => void>();
let inflight: Promise<void> | null = null;
let consumers = 0;
let timer: number | null = null;
let teardown: (() => void) | null = null;

function emit(next: State) {
  state = next;
  listeners.forEach((l) => l());
}

async function load(): Promise<void> {
  if (inflight) return inflight;
  inflight = (async () => {
    emit({ ...state, loading: true });
    try {
      const res = await fetch("/api/approvals/waiting", { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as { data?: WaitingForMe };
        if (json.data) {
          emit({ data: json.data, loading: false });
          return;
        }
      }
    } catch {
      // Keep the last good list: a stale number beats a broken header.
    }
    emit({ ...state, loading: false });
  })().finally(() => {
    inflight = null;
  });
  return inflight;
}

function start() {
  void load();
  timer = window.setInterval(() => void load(), POLL_MS);
  const onFocus = () => void load();
  window.addEventListener("focus", onFocus);
  const offApproval = onApprovalChanged(() => void load());
  teardown = () => {
    window.removeEventListener("focus", onFocus);
    offApproval();
    if (timer !== null) window.clearInterval(timer);
    timer = null;
  };
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getSnapshot = () => state;
const getServerSnapshot = () => state;

export function useWaitingForMe(enabled = true) {
  const snap = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  useEffect(() => {
    if (!enabled) return;
    consumers += 1;
    if (consumers === 1) start();
    else if (!state.data) void load();
    return () => {
      consumers -= 1;
      if (consumers === 0) {
        teardown?.();
        teardown = null;
      }
    };
  }, [enabled]);

  const reload = useCallback(() => load(), []);

  const items: WaitingItem[] = snap.data?.items ?? [];
  const late = items.filter((i) => isLate(i));
  return {
    items,
    count: items.length,
    lateCount: late.length,
    failedKinds: snap.data?.failed_kinds ?? [],
    onHold: snap.data?.on_hold ?? [],
    expiryEnabled: snap.data?.expiry_enabled ?? false,
    loaded: snap.data !== null,
    loading: snap.loading,
    reload,
  };
}
