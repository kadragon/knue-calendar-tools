import {
  AiResponseParseError, GatewayHttpError, ImageRejectedError, isGatewayAuthError,
  extractTextFromImage, generateEventInfos, generateSummary, type AiEnv,
} from "./lib/ai.js";
import {
  obtainAccessToken,
  listEvents,
  isEventDeleted,
  createEvent,
  eventUrl,
  type CalendarEnv,
  type GoogleCalendarEvent,
} from "./lib/calendar.js";
import { isDuplicate, computeHash } from "./lib/dedupe.js";
import { sendNotification } from "./lib/telegram.js";
import { DiagnosticError, errorClass, failure, logItemId } from "./lib/diagnostics.js";
import { fetchAttachmentImage, fetchRssFeed } from "./lib/knue.js";
import { parseRss } from "./lib/rss.js";
import { addStats, EMPTY_STATS, formatHarvestSummary, type HarvestStats } from "./lib/summary.js";
import {
  getProcessedRecord,
  completeItem,
  getPendingPlan,
  listPendingPlans,
  putPendingPlan,
  getMaxProcessedId,
  updateMaxProcessedId,
  getItemFailureCount,
  recordItemFailure,
  clearItemFailureCount,
  LEGACY_FEED_ID,
  type StateEnv,
} from "./lib/state.js";
import { isCovered, WatermarkTracker } from "./lib/watermark.js";
import { isWithinLastWeek, buildDescription, koreanDate, splitLongEvent, withValidPartTimes } from "./lib/transforms.js";
import type {
  CalendarEventInput,
  FeedSource,
  GoogleCalendarAttachment,
  ProcessedRecord,
  RssItem,
} from "./types.js";
import { buildAttachmentFromFile } from "./lib/utils.js";
import { Buffer } from "node:buffer";

export interface Env extends StateEnv, CalendarEnv, AiEnv {
  SIMILARITY_THRESHOLD?: string;
  LOOKBACK_DAYS?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_USER_ID?: string;
}

export const FEEDS: readonly FeedSource[] = [
  {
    id: LEGACY_FEED_ID,
    url: "https://www.knue.ac.kr/rssBbsNtt.do?bbsNo=28",
    label: "행사세미나",
  },
];

const MAX_CONSECUTIVE_ITEM_FAILURES = 3;
const MAX_HARVEST_MS = 8 * 60_000;
const MAX_ITEMS_PER_RUN = 20;
const MAX_PENDING_RETRIES_PER_FEED = 5;
// Posts announce events months ahead. Bounded because an endless recurring event has no last page.
const DUPLICATE_LOOKAHEAD_DAYS = 365;
const DESCRIPTION_MATCH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

interface HarvestBudget {
  remaining: number;
  deadline: number;
}

class HarvestDeadlineError extends Error {}

// Trace: AC-1, AC-2 — Only the internal deadline defers an attempted item.
function recordItemError(stats: HarvestStats, error: unknown, message: string): void {
  if (error instanceof HarvestDeadlineError) {
    stats.deferred += 1;
    return;
  }
  console.error(failure(message, error));
  if (isGatewayAuthError(error)) stats.aiAuthFailed += 1;
  else stats.itemFailed += 1;
}

function claimAttempt(budget: HarvestBudget): boolean {
  if (budget.remaining <= 0 || Date.now() >= budget.deadline) return false;
  budget.remaining -= 1;
  return true;
}

// Stage 1: Enrich item with OCR + AI outputs.
// I/O: image fetch and AI Gateway calls.
async function enrichItem(
  env: Env,
  item: RssItem,
): Promise<{ eventInputs: CalendarEventInput[] }> {
  let previewText: string | undefined;
  const image = await fetchAttachmentImage(item);
  if (image) {
    try {
      previewText = await extractTextFromImage(env, image);
    } catch (error) {
      const cause = error instanceof GatewayHttpError ? `HTTP ${error.status}`
        : error instanceof ImageRejectedError ? error.reason : errorClass(error);
      const details = `cause=${cause} type=${image.mimeType} bytes=${image.byteLength}`;
      // Trace: AC-1, AC-3 — only input rejections justify losing the image permanently.
      if (error instanceof ImageRejectedError ||
          (error instanceof GatewayHttpError && [400, 413, 415, 422].includes(error.status))) {
        console.warn(`Skipping announcement image for item ${logItemId(item.id)} ${details}`);
      } else {
        const message = `Announcement image extraction failed; retry the post ${details}`;
        if (isGatewayAuthError(error)) throw new GatewayHttpError(error.status, message);
        throw new DiagnosticError(message);
      }
    }
    if (previewText) {
      console.log(`OCR extracted ${previewText.length} chars from image for item ${logItemId(item.id)}`);
    }
  }

  const [summary, events] = await Promise.allSettled([
    generateSummary(env, {
      title: item.title,
      description: item.descriptionHtml,
      previewText,
      attachmentText: item.attachment?.filename
        ? `첨부파일: ${item.attachment.filename}`
        : undefined,
      link: item.link,
      pubDate: item.pubDate,
    }),
    generateEventInfos(env, item, previewText),
  ]);

  // A late summary auth failure must take precedence over a fast event parse failure.
  if (events.status === "rejected" && isGatewayAuthError(events.reason)) throw events.reason;
  if (summary.status === "rejected") throw summary.reason;
  if (events.status === "rejected") throw events.reason;
  const description = buildDescription(item, summary.value);
  const eventInputs = events.value.map((raw) => ({ ...raw, description }));

  return { eventInputs };
}

type PreparedEvent = {
  input: CalendarEventInput;
  hash: string;
  meta: ProcessedRecord;
  skipped?: true;
};

// Stage 2: Validate one event group (original + splits) against existing events.
// No external I/O — only crypto.subtle and in-memory comparison.
async function validateEventGroup(
  eventInput: CalendarEventInput,
  existingEvents: GoogleCalendarEvent[],
  feedId: string,
  itemId: string,
  threshold: number,
): Promise<PreparedEvent[]> {
  const eventsToCreate = splitLongEvent(eventInput);
  const prepared: PreparedEvent[] = [];

  for (const splitEvent of eventsToCreate) {
    const hash = await computeHash(splitEvent);
    const meta: ProcessedRecord = {
      eventId: "",
      nttNo: itemId,
      processedAt: new Date().toISOString(),
      hash,
      feedId,
    };

    const event: PreparedEvent = { input: splitEvent, hash, meta };
    if (await isDuplicate(existingEvents, splitEvent, { threshold, meta })) {
      console.log(`Duplicate detected for item ${logItemId(itemId)}`);
      // Trace: AC-1, AC-2 — Preserve the same split indices as a retry.
      event.skipped = true;
    }
    prepared.push(event);
  }

  return prepared;
}

interface PendingPlan {
  events: PreparedEvent[];
  attachment?: GoogleCalendarAttachment;
  rssUrl: string;
  duplicateHash?: string;
  confirmedEvents?: GoogleCalendarEvent[];
  lastAttemptedAt?: number;
}

async function prepareItemPlan(
  env: Env,
  feedId: string,
  item: RssItem,
  existingEvents: GoogleCalendarEvent[],
  similarityThreshold: number,
): Promise<PendingPlan> {
  const { eventInputs } = await enrichItem(env, item);
  const plan: PendingPlan = {
    events: [],
    attachment: buildAttachmentFromFile(item),
    rssUrl: item.link,
  };
  const seenInputs = new Set<string>();
  for (const eventInput of eventInputs) {
    const prepared = await validateEventGroup(
      eventInput, existingEvents, feedId, item.id, similarityThreshold,
    );
    for (const event of prepared) {
      if (event.skipped) plan.duplicateHash ??= event.hash;
      const key = JSON.stringify(event.input);
      if (seenInputs.has(key)) continue;
      plan.events.push(event);
      seenInputs.add(key);
    }
  }
  return plan;
}

async function stableEventId(feedId: string, itemId: string, index: number): Promise<string> {
  const key = new TextEncoder().encode(JSON.stringify([feedId, itemId, index]));
  const digest = await crypto.subtle.digest("SHA-256", key);
  return Buffer.from(digest).toString("hex");
}

function calendarWindow(env: Env, now: Date) {
  const lookbackDays = Number.parseInt(env.LOOKBACK_DAYS ?? "60", 10);
  return {
    start: now.getTime() - lookbackDays * DAY_MS,
    end: now.getTime() + DUPLICATE_LOOKAHEAD_DAYS * DAY_MS,
  };
}

type CalendarWindow = ReturnType<typeof calendarWindow>;

function eventTime(value: GoogleCalendarEvent['start']): number {
  return Date.parse(value?.dateTime ?? `${value?.date}T00:00:00+09:00`);
}

// Trace: AC-1 — A legacy plan can prove the year of a short label by its
// companion's date and reciprocal title, even if that part was already skipped.
function restoreSplitDate({ input, meta }: PreparedEvent, events: PreparedEvent[]): CalendarEventInput {
  if (input.splitOtherDate) return input;
  const match = /^(.*) \((?:~(\d{2}-\d{2})|(\d{2}-\d{2})~)\)$/s.exec(input.title);
  if (!match) return input;
  const [, title, end, start] = match;
  const companion = end ? `${title} (${input.startDate}~)` : `${title} (~${input.startDate})`;
  const year = koreanDate(new Date(meta.processedAt)).slice(0, 4);
  const splitOtherDate = `${year}-${end ?? start}`;
  const paired = events.some(({ input: part }) =>
    part.title === companion && part.startDate === splitOtherDate);
  return paired ? { ...input, splitOtherDate } : input;
}

async function executeItemPlan(
  env: Env,
  feedId: string,
  itemId: string,
  plan: PendingPlan,
  accessToken: string,
  existingEvents: GoogleCalendarEvent[],
  deadline: number,
  window: CalendarWindow,
  stats: HarvestStats,
  retryThreshold?: number,
): Promise<GoogleCalendarEvent[]> {
  const createdEvents = plan.confirmedEvents ??= [];
  // Trace: AC-1, AC-3 — Only compare retries with other posts, never this plan's own writes.
  const otherPosts = retryThreshold === undefined ? [] : existingEvents.filter((event) => {
    const source = event.extendedProperties?.private;
    return source?.nttNo && (source.nttNo !== itemId || (source.feedId ?? LEGACY_FEED_ID) !== feedId);
  });
  // Trace: AC-1 — Later posts must see confirmed inserts even if the next write fails.
  const remember = (event: GoogleCalendarEvent) => {
    if (!existingEvents.some((known) => known.id === event.id)) {
      existingEvents.push(matchDistantEventByTitle(event, new Date()));
    }
  };
  const previouslyConfirmed = createdEvents.length;

  if (plan.events.length > 0) {
    plan.lastAttemptedAt = Date.now();
    await putPendingPlan(env, feedId, itemId, plan);
  }
  // Trace: AC-2 — Keep original indices for stable IDs. Only confirmed inputs get alerts.
  const confirmedInputs: PreparedEvent[] = [];
  for (const [index, event] of plan.events.entries()) {
    if (event.skipped) continue;
    if (confirmedInputs.length < previouslyConfirmed) {
      confirmedInputs.push(event);
      continue;
    }
    if (Date.now() >= deadline) throw new HarvestDeadlineError("Harvest time budget exhausted");
    const eventId = await stableEventId(feedId, itemId, index);
    const input = withValidPartTimes(retryThreshold === undefined ? event.input : restoreSplitDate(event, plan.events));
    // An earlier insert may have succeeded despite a timeout. Let createEvent verify ownership.
    if (retryThreshold !== undefined && !existingEvents.some((known) => known.id === eventId)
        && await isDuplicate(otherPosts, input, { threshold: retryThreshold })) {
      event.skipped = true;
      plan.duplicateHash ??= event.hash;
      continue;
    }
    const created = await createEvent(env, accessToken, {
      eventId, input, meta: event.meta, attachment: plan.attachment, deadline,
    });
    confirmedInputs.push(event);
    createdEvents.push(created);
    remember(created);
    await putPendingPlan(env, feedId, itemId, plan);
  }

  if (Date.now() >= deadline) throw new HarvestDeadlineError("Harvest time budget exhausted");
  const last = createdEvents.at(-1);
  await completeItem(env, feedId, itemId, {
    eventId: last?.id ?? (plan.duplicateHash ? "duplicate-skip" : ""),
    nttNo: itemId,
    processedAt: new Date().toISOString(),
    hash: confirmedInputs.at(-1)?.hash ?? plan.duplicateHash ?? "",
    feedId,
  });

  for (const [index, event] of createdEvents.entries()) {
    // Trace: AC-1, AC-2 — Never restore stale dates to the list. Check the ID before dropping an alert.
    if (index < previouslyConfirmed && !existingEvents.some((known) => known.id === event.id)) {
      if (eventTime(event.start) < window.end && eventTime(event.end) > window.start) {
        const remaining = deadline - Date.now();
        if (remaining > 0 && await isEventDeleted(env, accessToken, event.id, remaining)) continue;
      } else {
        remember(event);
      }
    }
    // Trace: AC-1 — Keep delivery outcomes separate from the completed Calendar plan.
    const outcome = await sendNotification({
      eventTitle: confirmedInputs[index].input.title,
      rssUrl: plan.rssUrl,
      eventUrl: eventUrl(env, event),
    }, env, deadline - Date.now());
    if (outcome === "failed" || outcome === "unknown") {
      if (outcome === "failed") stats.notifyFailed += 1;
      else stats.notifyUnknown += 1;
      console.error(`[Telegram] item=${logItemId(itemId)} event=${index + 1} outcome=${outcome}`);
    }
  }
  return createdEvents;
}

export async function processNewItem(
  env: Env,
  feedId: string,
  item: RssItem,
  accessToken: string,
  existingEvents: GoogleCalendarEvent[],
  similarityThreshold: number,
  deadline = Date.now() + MAX_HARVEST_MS,
  window = calendarWindow(env, new Date()),
  stats: HarvestStats = { ...EMPTY_STATS },
): Promise<GoogleCalendarEvent[]> {
  const saved = await getPendingPlan<PendingPlan>(env, feedId, item.id);
  const plan = saved ?? await prepareItemPlan(env, feedId, item, existingEvents, similarityThreshold);
  return executeItemPlan(
    env, feedId, item.id, plan, accessToken, existingEvents, deadline, window, stats, saved ? similarityThreshold : undefined,
  );
}

// Short summaries of different posts can read alike. A distant event is matched by title alone, so
// that a different event at the same time is still added.
function matchDistantEventByTitle(event: GoogleCalendarEvent, now: Date): GoogleCalendarEvent {
  const distant = eventTime(event.start) >= now.getTime() + DESCRIPTION_MATCH_DAYS * DAY_MS;
  return distant ? { ...event, description: undefined } : event;
}

export async function run(
  env: Env,
  feeds: readonly FeedSource[] = FEEDS,
): Promise<HarvestStats> {
  const budget = { remaining: MAX_ITEMS_PER_RUN, deadline: Date.now() + MAX_HARVEST_MS };
  const accessToken = await obtainAccessToken(env);
  const now = new Date();
  const window = calendarWindow(env, now);
  const [listed, similarityThreshold] = await Promise.all([
    listEvents(env, accessToken, {
      timeMin: new Date(window.start).toISOString(),
      timeMax: new Date(window.end).toISOString(),
    }),
    Promise.resolve(Number.parseFloat(env.SIMILARITY_THRESHOLD ?? "0.85")),
  ]);

  const existing = listed.map((event) => matchDistantEventByTitle(event, now));
  const total: HarvestStats = { ...EMPTY_STATS };

  for (const feed of feeds) {
    // Trace: AC-1 — Keep completed work visible even when a later state call fails.
    const stats = { ...EMPTY_STATS };
    try {
      await runFeed(env, feed, accessToken, existing, similarityThreshold, budget, stats, window);
    } catch (error) {
      console.error(failure(`Failed to process feed ${feed.id}`, error));
      stats.feedFailed += 1;
    }
    addStats(total, stats);
  }

  console.log(formatHarvestSummary(total));
  return total;
}

// Counts one parse failure. Reports false when the count cannot be stored, so the item is retried.
async function reachedFailureLimit(env: Env, feedId: string, itemId: string): Promise<boolean> {
  try {
    const failures = await recordItemFailure(env, feedId, itemId);
    if (failures < MAX_CONSECUTIVE_ITEM_FAILURES) return false;
    // Trace: AC-2 — the third item-specific parse failure makes the item permanently skippable.
    console.warn(
      `[${feedId}] Permanently skipped item ${logItemId(itemId)} after ${failures} consecutive parse failures`,
    );
    return true;
  } catch (error) {
    console.error(failure(`Failed to record the failure of item ${logItemId(itemId)} (feed=${feedId})`, error));
    return false;
  }
}

async function runFeed(
  env: Env,
  feed: FeedSource,
  accessToken: string,
  existing: GoogleCalendarEvent[],
  similarityThreshold: number,
  budget: HarvestBudget,
  stats: HarvestStats,
  window: CalendarWindow,
): Promise<void> {
  let skippedItems = 0;
  const alreadyProcessedItems: string[] = [];
  const watermark = new WatermarkTracker();
  const seen = new Set<string>();

  const plans = await listPendingPlans<PendingPlan>(env, feed.id);
  plans.sort((a, b) => (a.plan.lastAttemptedAt ?? 0) - (b.plan.lastAttemptedAt ?? 0));
  for (const [index, { nttNo, plan }] of plans.entries()) {
    seen.add(nttNo);
    if (index >= MAX_PENDING_RETRIES_PER_FEED || !claimAttempt(budget)) {
      watermark.retrySavedPlan(nttNo);
      stats.deferred += 1;
      continue;
    }
    try {
      const result = await executeItemPlan(
        env, feed.id, nttNo, plan, accessToken, existing, budget.deadline, window, stats, similarityThreshold,
      );
      stats.processed += 1;
      stats.created += result.length;
      watermark.handled(nttNo);
    } catch (error) {
      recordItemError(stats, error, `Failed to resume item ${logItemId(nttNo)} (feed=${feed.id})`);
      watermark.retrySavedPlan(nttNo);
    }
  }

  let items: RssItem[];
  try {
    items = parseRss(await fetchRssFeed(feed.url));
  } catch (error) {
    console.error(failure(`Failed to read RSS for feed ${feed.id}`, error));
    stats.rssFailed += 1;
    return;
  }
  const maxProcessedId = await getMaxProcessedId(env, feed.id);
  let sawCoveredItem = false;
  for (const [position, item] of items.entries()) {
    if (seen.has(item.id)) continue;
    const covered = isCovered(item.id, maxProcessedId);
    // State calls are inside the try as well: one that fails must not stop the other items.
    // Each item reads its state before any AI or calendar call, so a lost lease, which makes
    // every state call throw, still ends the external work.
    try {
      if (covered) {
        // Trace: AC-1 — RSS order can differ from ID order. Keep scanning for new
        // items, but only clear and count the first covered item as before.
        if (sawCoveredItem) continue;
        sawCoveredItem = true;
        await clearItemFailureCount(env, feed.id, item.id);
        alreadyProcessedItems.push(item.id);
        stats.processed += 1;
        continue;
      }

      if (!isWithinLastWeek(item.pubDate)) {
        skippedItems += 1;
        continue;
      }

      // Trace: AC-1 — Repeated RSS entries share a single retry budget and failure count.
      seen.add(item.id);
      // Check the processed record for every item, not just non-numeric ids: once a failure
      // caps the watermark, the numeric items above the cap are re-read each run, and only
      // this lookup keeps them from paying for AI enrichment (and re-writing their record)
      // again. They still count as handled so the watermark can move once the failure clears.
      const already = await getProcessedRecord(env, feed.id, item.id);
      if (already) {
        // Trace: AC-1 — a successful prior run clears any stale failure streak.
        await clearItemFailureCount(env, feed.id, item.id);
        alreadyProcessedItems.push(item.id);
        stats.processed += 1;
        watermark.handled(item.id);
        continue;
      }

      const failureCount = await getItemFailureCount(env, feed.id, item.id);
      if (failureCount >= MAX_CONSECUTIVE_ITEM_FAILURES) {
        // Trace: AC-2 — a previously exhausted failure streak is never sent to AI again.
        console.warn(
          `[${feed.id}] Permanently skipped item ${logItemId(item.id)} after ${failureCount} consecutive failures`,
        );
        stats.processed += 1;
        watermark.handled(item.id);
        continue;
      }

      if (!claimAttempt(budget)) {
        watermark.stopEarly();
        stats.deferred += 1;
        for (const later of items.slice(position + 1)) {
          if (seen.has(later.id) || isCovered(later.id, maxProcessedId) || !isWithinLastWeek(later.pubDate)) continue;
          seen.add(later.id);
          stats.deferred += 1;
        }
        break;
      }

      const results = await processNewItem(
        env, feed.id, item, accessToken, existing, similarityThreshold, budget.deadline, window, stats,
      );
      stats.processed += 1;
      stats.created += results.length;
      watermark.handled(item.id);
    } catch (error) {
      recordItemError(stats, error, `Failed to process item ${logItemId(item.id)} (feed=${feed.id})`);
      if (covered) continue;
      if (error instanceof AiResponseParseError && await reachedFailureLimit(env, feed.id, item.id)) {
        watermark.handled(item.id);
      } else {
        watermark.retry(item.id);
      }
    }
  }

  // Items above the new watermark are re-read next run — duplicate creation is already
  // blocked by validateEventGroup.
  // Keep this feed's checkpoint unchanged throughout an authentication failure.
  const nextWatermark = stats.aiAuthFailed ? null : watermark.resolve(feed.id);
  if (nextWatermark !== null) {
    await updateMaxProcessedId(env, feed.id, nextWatermark.toString());
  }

  if (skippedItems > 0) {
    console.log(`[${feed.id}] Skipped ${skippedItems} items (older than 1 week)`);
  }

  if (alreadyProcessedItems.length > 0) {
    console.log(
      `[${feed.id}] Already processed ${alreadyProcessedItems.length} items (max_id: ${maxProcessedId})`,
    );
  }
}
