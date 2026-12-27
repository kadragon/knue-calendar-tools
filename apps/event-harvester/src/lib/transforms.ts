import { failure } from "./diagnostics.js";
import type { RssItem, AiSummary, CalendarEventInput } from "../types.js";
import { deduplicateLinks } from "./utils.js";

const MAX_HIGHLIGHTS = 4;
const MAX_ACTION_ITEMS = 2;
const LINKS_HEADING = "관련 링크:\n";

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

export function koreanDate(date: Date): string {
  return new Date(date.getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}

export function normalizeDate(pubDate: string): string {
  const parsed = new Date(pubDate);
  if (Number.isFinite(parsed.getTime())) {
    const normalized = koreanDate(parsed);
    // Trace: AC-10 — Date can roll an impossible ISO date into the next month.
    if (!/^\d{4}-\d{2}-\d{2}$/.test(pubDate) || normalized === pubDate) return normalized;
  }
  return koreanDate(new Date());
}

export function isWithinLastWeek(pubDate: string): boolean {
  if (!pubDate) return true;
  try {
    // Trace: AC-1 — Compare calendar days independently of the host time zone.
    const today = koreanDate(new Date());
    const diffDays = (Date.parse(today) - Date.parse(normalizeDate(pubDate))) / (1000 * 60 * 60 * 24);
    return diffDays <= 7 && diffDays >= -30;
  } catch (error) {
    console.warn(failure("Failed to parse pubDate for filtering", error));
    // fail-open: include the item rather than silently dropping it on a parse error
    return true;
  }
}

export function buildDescription(item: RssItem, summary: AiSummary): string {
  const parts: string[] = [];
  parts.push(summary.summary);
  const limitedHighlights = summary.highlights.slice(0, MAX_HIGHLIGHTS);
  if (limitedHighlights.length > 0) {
    parts.push("주요 포인트:\n" + limitedHighlights.map((line) => `- ${line}`).join("\n"));
  }
  const limitedActions = summary.actionItems.slice(0, MAX_ACTION_ITEMS);
  if (limitedActions.length > 0) {
    parts.push("확인/신청 사항:\n" + limitedActions.map((line) => `- ${line}`).join("\n"));
  }
  if (summary.links.length > 0 || item.link) {
    const uniqueLinks = deduplicateLinks(item.link, summary.links);
    parts.push(LINKS_HEADING + uniqueLinks.map((link) => `- ${link}`).join("\n"));
  }
  return parts.join("\n\n");
}

/** The description without the links that buildDescription puts last. */
export function withoutLinks(description: string): string {
  const linksStart = description.lastIndexOf(`${LINKS_HEADING}- `);
  return linksStart < 0 ? description : description.slice(0, linksStart);
}

export function formatDateForDisplay(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`formatDateForDisplay: expected YYYY-MM-DD, got "${date}"`);
  }
  const currentYear = koreanDate(new Date()).slice(0, 4);
  return date.slice(0, 4) === currentYear ? date.substring(5) : date;
}

export function calculateDaysDuration(startDate: string, endDate: string): number {
  const start = new Date(`${startDate}T00:00:00Z`);
  const end = new Date(`${endDate}T00:00:00Z`);
  const diffDays = (end.getTime() - start.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays + 1;
}

/**
 * A part of a split event gets both times of the whole event. When the end time is the earlier
 * one, the start part keeps only the start time and the end part only the end time. Plans saved
 * before this rule hold such parts, so the part is recognized by the title suffix from the split.
 */
export function withValidPartTimes(part: CalendarEventInput): CalendarEventInput {
  const { startDate, endDate, startTime, endTime, title } = part;
  if (startDate !== endDate || !startTime || !endTime || endTime >= startTime) return part;
  const time = title.endsWith("~)") ? endTime : startTime;
  return { ...part, startTime: time, endTime: time };
}

/**
 * A timed insert needs both times, so an event with only one gets the other. A missing end time is
 * the start time. A missing start time is the end time (a deadline) on a single day, else midnight,
 * so the first day is covered. When such an event is split, only the part on the day of the stated
 * time is timed, because that time says nothing about the other day.
 */
export function splitLongEvent(eventInput: CalendarEventInput): CalendarEventInput[] {
  const { startDate, endDate, startTime, endTime } = eventInput;
  const duration = calculateDaysDuration(startDate, endDate);
  if (duration <= 3) {
    if (startTime) return [{ ...eventInput, endTime: endTime ?? startTime }];
    if (!endTime) return [eventInput];
    return [{ ...eventInput, startTime: startDate === endDate ? endTime : "00:00" }];
  }

  const formattedStartDate = formatDateForDisplay(startDate);
  const formattedEndDate = formatDateForDisplay(endDate);

  const startEvent: CalendarEventInput = {
    ...eventInput,
    title: `${eventInput.title} (~${formattedEndDate})`,
    splitOtherDate: endDate,
    endDate: startDate,
    endTime: startTime && (endTime ?? startTime),
  };

  const endEvent: CalendarEventInput = {
    ...eventInput,
    title: `${eventInput.title} (${formattedStartDate}~)`,
    splitOtherDate: startDate,
    startDate: endDate,
    startTime: endTime && (startTime ?? endTime),
  };

  return [startEvent, endEvent].map(withValidPartTimes);
}
