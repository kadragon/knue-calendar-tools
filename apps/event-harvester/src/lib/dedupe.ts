import type { CalendarEventInput, ProcessedRecord } from "../types.js";
import { SUMMARY_FALLBACK } from "./ai.js";
import { exclusiveEndDate, type GoogleCalendarEvent } from "./calendar.js";
import { LEGACY_FEED_ID } from "./state.js";
import { koreanDate, withoutLinks } from "./transforms.js";

export function normalizedLevenshtein(a: string, b: string): number {
  const source = a.trim().toLowerCase();
  const target = b.trim().toLowerCase();
  if (source === target) return 1;
  if (source.length === 0 || target.length === 0) return 0;
  const matrix: number[][] = Array.from({ length: source.length + 1 }, () => []);
  for (let i = 0; i <= source.length; i += 1) matrix[i][0] = i;
  for (let j = 0; j <= target.length; j += 1) matrix[0][j] = j;

  for (let i = 1; i <= source.length; i += 1) {
    for (let j = 1; j <= target.length; j += 1) {
      if (source[i - 1] === target[j - 1]) {
        matrix[i][j] = matrix[i - 1][j - 1];
      } else {
        matrix[i][j] = Math.min(
          matrix[i - 1][j] + 1,
          matrix[i][j - 1] + 1,
          matrix[i - 1][j - 1] + 1,
        );
      }
    }
  }

  const distance = matrix[source.length][target.length];
  const maxLength = Math.max(source.length, target.length);
  return 1 - distance / maxLength;
}

function normalizeText(text: string | undefined): string {
  return (text ?? "").replace(/\s+/g, " ").trim();
}

// Trace: AC-1, AC-2 — Only infer the nearest year for plans and markers without the original date.
function expandSplitDate(title: string, day: string, otherDate?: string): string {
  return title.replace(/ \((~?)(\d{2}-\d{2})(~?)\)$/, (suffix, before, date, after) => {
    if (before === after) return suffix;
    if (otherDate?.slice(5) === date) return ` (${before}${otherDate}${after})`;
    let year = Number(day.slice(0, 4));
    if (before && date < day.slice(5)) year++;
    if (after && date > day.slice(5)) year--;
    return ` (${before}${year}-${date}${after})`;
  });
}

// A legacy short label alone cannot prove a multi-year span. Its companion
// marker shows the full date of this day, since the two years differ.
function hasLegacyPair(
  existing: GoogleCalendarEvent[], title: string, day: string, otherDate: string,
): boolean {
  const start = day < otherDate;
  const suffix = start ? ` (~${otherDate.slice(5)})` : ` (${otherDate.slice(5)}~)`;
  if (!title.endsWith(suffix)) return false;
  const companion = title.slice(0, -suffix.length) + (start ? ` (${day}~)` : ` (~${day})`);
  return existing.some(event => {
    if (normalizeText(event.summary) !== companion) return false;
    const range = getEventTimeRange(event);
    return (range ? koreanDate(range.start) : event.start?.date) === otherDate;
  });
}

function comparableDescription(description: string): string {
  const text = normalizeText(withoutLinks(description));
  return text === SUMMARY_FALLBACK ? "" : text;
}

/**
 * Parse ISO 8601 datetime string to Date object
 * Handles format: YYYY-MM-DDTHH:MM:SS+09:00 or similar
 */
export function parseDateTime(isoString: string): Date {
  try {
    const date = new Date(isoString);
    // Check if the date is valid
    if (Number.isNaN(date.getTime())) {
      throw new Error(`Invalid datetime: ${isoString}`);
    }
    return date;
  } catch (error) {
    throw new Error(`Failed to parse datetime: ${isoString}`);
  }
}

/**
 * Extract time range from Google Calendar event
 * Returns {start, end} in Date objects, or null if all-day event
 */
export function getEventTimeRange(
  event: GoogleCalendarEvent,
): { start: Date; end: Date } | null {
  // All-day event: has date property
  if (event.start?.date) {
    return null;
  }

  // Timed event: has dateTime property
  if (!event.start?.dateTime || !event.end?.dateTime) {
    return null;
  }

  try {
    return {
      start: parseDateTime(event.start.dateTime),
      end: parseDateTime(event.end.dateTime),
    };
  } catch {
    return null;
  }
}

/**
 * Extract time range from candidate event input
 * Returns {start, end} in Date objects, or null if all-day event
 */
export function getInputTimeRange(
  input: CalendarEventInput,
  day: string,
): { start: Date; end: Date } | null {
  // All-day event: no startTime/endTime
  if (!input.startTime) {
    return null;
  }

  try {
    // Assume KST timezone
    const startStr = `${day}T${input.startTime}:00+09:00`;
    const endDate = input.endDate ?? day;
    const endStr = `${endDate}T${input.endTime ?? "23:59"}:00+09:00`;

    return {
      start: parseDateTime(startStr),
      end: parseDateTime(endStr),
    };
  } catch {
    return null;
  }
}

/**
 * Check if two time ranges overlap
 * Trace: AC-2 — A point event only overlaps another point at the same instant.
 */
export function timeRangesOverlap(
  range1: { start: Date; end: Date },
  range2: { start: Date; end: Date },
): boolean {
  const point1 = range1.start.getTime() === range1.end.getTime();
  const point2 = range2.start.getTime() === range2.end.getTime();
  if (point1 || point2) {
    return point1 && point2 && range1.start.getTime() === range2.start.getTime();
  }
  return range1.start < range2.end && range2.start < range1.end;
}

export async function computeHash(input: {
  title: string;
  description: string;
  startDate: string;
}): Promise<string> {
  const payload = `${input.title}::${input.startDate}::${input.description}`;
  const buffer = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, "0");
  }
  return hex;
}

export async function isDuplicate(
  existing: GoogleCalendarEvent[],
  candidate: CalendarEventInput,
  options: { threshold: number; meta?: ProcessedRecord },
): Promise<boolean> {
  const day = candidate.startDate;
  const normalizedTitle = normalizeText(candidate.title);
  const expandedTitle = expandSplitDate(normalizedTitle, day, candidate.splitOtherDate);
  const normalizedDescription = comparableDescription(candidate.description);
  const inputTimeRange = getInputTimeRange(candidate, day);

  for (const event of existing) {
    // 1. Check nttNo exact match (highest priority)
    // nttNo can collide across feeds; require feedId agreement when advertised.
    // Legacy events (pre-namespacing) have no feedId and implicitly belong to the legacy
    // feed, so they may only loose-match new items from that same legacy feed.
    if (options.meta?.nttNo && event.extendedProperties?.private?.nttNo === options.meta.nttNo) {
      const eventFeedId = event.extendedProperties?.private?.feedId;
      const metaFeedId = options.meta.feedId;
      if (eventFeedId && metaFeedId) {
        if (eventFeedId === metaFeedId) return true;
      } else if (metaFeedId === LEGACY_FEED_ID) {
        return true;
      }
    }

    // Trace: AC-1, AC-2 — Compare the start day in the candidate's time zone (+09:00).
    const eventTimeRange = getEventTimeRange(event);
    const eventDate = eventTimeRange
      ? koreanDate(eventTimeRange.start)
      : event.start?.date;
    if (eventDate !== day) continue;

    // 3. Check time range overlap (if both are timed events)
    if (eventTimeRange && inputTimeRange) {
      // Both are timed events: must have time overlap to be considered duplicate
      if (!timeRangesOverlap(eventTimeRange, inputTimeRange)) {
        continue; // No time overlap, not a duplicate
      }
    } else if (!eventTimeRange && !inputTimeRange) {
      // Trace: AC-1 — A shared start does not imply the same last day.
      if (event.end?.date && event.end.date !== exclusiveEndDate(candidate.endDate)) continue;
    } else {
      // One is timed, one is all-day: different types, continue to next event
      continue;
    }

    // 4. Compare title and description similarity. The links are left out: they differ by a few
    // digits between posts, so they make short descriptions of different events look alike.
    const listedTitle = normalizeText(event.summary);
    const listedDate = event.extendedProperties?.private?.splitOtherDate;
    const exactTitle = expandedTitle === expandSplitDate(listedTitle, day, listedDate)
      || (!listedDate && candidate.splitOtherDate
        && expandedTitle === expandSplitDate(listedTitle, day, candidate.splitOtherDate)
        && hasLegacyPair(existing, listedTitle, day, candidate.splitOtherDate));
    const titleScore = exactTitle ? 1 : normalizedLevenshtein(normalizedTitle, listedTitle);
    // Two empty texts score 1, so ignore descriptions with only links or a failure message.
    const descScore = normalizedDescription === "" ? 0 : normalizedLevenshtein(
      normalizedDescription,
      comparableDescription(event.description ?? ""),
    );
    const maxScore = Math.max(titleScore, descScore);
    if (maxScore >= options.threshold) {
      return true;
    }
  }
  return false;
}
