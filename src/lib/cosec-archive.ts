import type { SupabaseClient } from "@supabase/supabase-js";
import { pollEvents, type CosecDevice, type CosecEvent } from "@/lib/cosec";

/** Events asked for in one request to a door. */
export const ARCHIVE_PAGE = 100;
/** Requests per door per 5-minute run, so a door with a long history is back-filled over several runs. */
export const ARCHIVE_PAGES_PER_RUN = 5;
/** Some doors stall on large answers over a weak link: after a failed request the page shrinks, never below this. */
export const ARCHIVE_MIN_PAGE = 5;
/** Failed requests per door per run before giving up until the next run (each can wait out the request timeout). */
export const ARCHIVE_MAX_FAILURES_PER_RUN = 2;
/** A door unreachable this long is at risk of overwriting events nobody has copied yet. */
export const AT_RISK_AFTER_MS = 24 * 60 * 60 * 1000;

export type ArchiveCursor = {
  epoch: number;
  rollOverCount: number;
  seqNumber: number;
};

/** The last event we stored, used to prove the door still holds the same history. */
export type ArchiveAnchor = {
  roll_over_count: number;
  seq_number: number;
  event_id: number;
  device_date: string | null;
  device_time: string | null;
};

/**
 * Pure: does the first event the door returned (asked for from our last stored position)
 * match the event we stored there? If not, or the door returned nothing, the door has
 * restarted its numbering and the position we hold points at different events.
 */
export function anchorStillValid(first: CosecEvent | undefined, anchor: ArchiveAnchor): boolean {
  if (!first) return false;
  return (
    first.rollOverCount === anchor.roll_over_count &&
    first.seqNumber === anchor.seq_number &&
    first.eventId === anchor.event_id &&
    first.date === (anchor.device_date ?? "") &&
    first.time === (anchor.device_time ?? "")
  );
}

/** Pure: one archive row for an event the door reported. */
export function toRawRow(deviceId: string, epoch: number, e: CosecEvent): Record<string, unknown> {
  return {
    device_id: deviceId,
    epoch,
    roll_over_count: e.rollOverCount,
    seq_number: e.seqNumber,
    event_id: e.eventId,
    event_time: e.eventTime.toISOString(),
    device_date: e.date,
    device_time: e.time,
    detail1: e.detail1,
    detail2: e.detail2,
    detail3: e.detail3,
    detail4: e.detail4,
    detail5: e.detail5,
    raw: e.raw,
  };
}

/**
 * Pure: the access-log cursor points past the newest event the door holds. That happens when a door
 * restarted its numbering before the archive existed (so no stored event could prove it), and the
 * cursor would otherwise ask for events that do not exist yet and skip every new one.
 * Only meaningful once the archive has read the door to its end.
 */
export function cursorAheadOfDoor(
  processing: { rollOverCount: number; seqNumber: number },
  doorNewest: { rollOverCount: number; seqNumber: number }
): boolean {
  if (processing.seqNumber === 0 && processing.rollOverCount === 0) return false;
  return (
    processing.rollOverCount > doorNewest.rollOverCount ||
    (processing.rollOverCount === doorNewest.rollOverCount && processing.seqNumber > doorNewest.seqNumber)
  );
}

export type ArchiveResult = {
  stored: number;
  /** The door restarted its numbering during this run. */
  reset: boolean;
  /** The archive has read the door up to its newest event. */
  reachedEnd?: boolean;
  /** Newest event archived in the current epoch. */
  rollOverCount?: number;
  seqNumber?: number;
  /** Archiving is switched off until migration 00833 is applied. */
  unavailable?: boolean;
};

/**
 * Copy every new event from one door into cosec_raw_events, before any filtering.
 * Starts from sequence 0, so a door's existing history is back-filled over a few runs.
 * Detects a door that restarted its event numbering and starts a new epoch instead of
 * silently skipping its new events. Never throws.
 */
export async function archiveDeviceEvents(
  admin: SupabaseClient,
  deviceId: string,
  device: CosecDevice
): Promise<ArchiveResult> {
  const result: ArchiveResult = { stored: 0, reset: false };
  try {
    const { data: row, error: curErr } = await admin
      .from("cosec_devices")
      .select("archive_epoch, archive_roll_over_count, archive_seq_number")
      .eq("id", deviceId)
      .maybeSingle();
    if (curErr || !row) {
      // Before migration 00833 the columns do not exist: skip quietly, polling carries on.
      return { ...result, unavailable: true };
    }

    const cursor: ArchiveCursor = {
      epoch: row.archive_epoch ?? 0,
      rollOverCount: row.archive_roll_over_count ?? 0,
      seqNumber: row.archive_seq_number ?? 0,
    };

    let pageSize = ARCHIVE_PAGE;
    let failures = 0;
    for (let page = 0; page < ARCHIVE_PAGES_PER_RUN; ) {
      // Ask from our last stored event (inclusive) so the first event proves the door's history is unchanged.
      const hasAnchor = cursor.seqNumber > 0;
      let events: CosecEvent[];
      try {
        ({ events } = await pollEvents(device, cursor.rollOverCount, hasAnchor ? cursor.seqNumber : 1, pageSize));
      } catch (err) {
        // A weak link can stall on a large answer: retry smaller, keeping what is already stored.
        failures += 1;
        if (failures >= ARCHIVE_MAX_FAILURES_PER_RUN || pageSize <= ARCHIVE_MIN_PAGE) {
          console.error("[cosec-archive] door not answering:", err instanceof Error ? err.message : err);
          break;
        }
        pageSize = Math.max(ARCHIVE_MIN_PAGE, Math.floor(pageSize / 4));
        continue;
      }
      page += 1;

      let fresh = events;
      if (hasAnchor) {
        const { data: anchor } = await admin
          .from("cosec_raw_events")
          .select("roll_over_count, seq_number, event_id, device_date, device_time")
          .eq("device_id", deviceId)
          .eq("epoch", cursor.epoch)
          .eq("roll_over_count", cursor.rollOverCount)
          .eq("seq_number", cursor.seqNumber)
          .maybeSingle();

        if (anchor && !anchorStillValid(events[0], anchor as ArchiveAnchor)) {
          // The door no longer holds the history we copied: its numbering restarted.
          cursor.epoch += 1;
          cursor.rollOverCount = 0;
          cursor.seqNumber = 0;
          result.reset = true;
          await admin
            .from("cosec_devices")
            .update({
              archive_epoch: cursor.epoch,
              archive_roll_over_count: 0,
              archive_seq_number: 0,
              last_reset_at: new Date().toISOString(),
            })
            .eq("id", deviceId);
          continue; // read the door again from its first event
        }
        fresh = events.filter(
          (e) => e.rollOverCount > cursor.rollOverCount || (e.rollOverCount === cursor.rollOverCount && e.seqNumber > cursor.seqNumber)
        );
      }

      if (fresh.length === 0) { result.reachedEnd = true; break; }

      const { error: insErr } = await admin
        .from("cosec_raw_events")
        .upsert(fresh.map((e) => toRawRow(deviceId, cursor.epoch, e)), {
          onConflict: "device_id,epoch,roll_over_count,seq_number",
          ignoreDuplicates: true,
        });
      if (insErr) {
        console.error("[cosec-archive] insert failed:", insErr.message);
        return { ...result, unavailable: true };
      }
      result.stored += fresh.length;

      const last = fresh[fresh.length - 1];
      cursor.rollOverCount = last.rollOverCount;
      cursor.seqNumber = last.seqNumber;
      await admin
        .from("cosec_devices")
        .update({ archive_roll_over_count: cursor.rollOverCount, archive_seq_number: cursor.seqNumber })
        .eq("id", deviceId);

      if (events.length < pageSize) { result.reachedEnd = true; break; } // reached the door's newest event
    }
    result.rollOverCount = cursor.rollOverCount;
    result.seqNumber = cursor.seqNumber;
  } catch (err) {
    console.error("[cosec-archive] error:", err instanceof Error ? err.message : err);
  }
  return result;
}
