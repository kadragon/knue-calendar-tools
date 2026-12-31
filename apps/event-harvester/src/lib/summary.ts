export interface HarvestStats {
  processed: number;
  created: number;
  rssFailed: number;
  itemFailed: number;
  aiAuthFailed: number;
  notifyFailed: number;
  notifyUnknown: number;
  feedFailed: number;
  deferred: number;
}

export const EMPTY_STATS: Readonly<HarvestStats> = {
  processed: 0,
  created: 0,
  rssFailed: 0,
  itemFailed: 0,
  aiAuthFailed: 0,
  notifyFailed: 0,
  notifyUnknown: 0,
  feedFailed: 0,
  deferred: 0,
};

export function addStats(total: HarvestStats, part: Partial<HarvestStats>): void {
  for (const key of Object.keys(total) as (keyof HarvestStats)[]) {
    total[key] += part[key] ?? 0;
  }
}

// One log line made only of counts and fixed reason codes: never error text or notice
// content. status=clean means no failure or deferral was observed; it does not prove that
// every source notice reached the harvester.
export function formatHarvestSummary(stats: HarvestStats): string {
  const reasons = [
    stats.rssFailed > 0 ? "rss_failed" : "",
    stats.aiAuthFailed > 0 ? "ai_auth_failed" : "",
    stats.itemFailed > 0 ? "item_failed" : "",
    stats.notifyFailed > 0 ? "notify_failed" : "",
    stats.notifyUnknown > 0 ? "notify_unknown" : "",
    stats.feedFailed > 0 ? "feed_failed" : "",
    stats.deferred > 0 ? "deferred" : "",
  ].filter(Boolean);
  return [
    "Harvest summary",
    `created=${stats.created}`,
    `processed=${stats.processed}`,
    `rss_failed=${stats.rssFailed}`,
    `item_failed=${stats.itemFailed}`,
    ...(stats.aiAuthFailed ? [`ai_auth_failed=${stats.aiAuthFailed}`] : []),
    ...(stats.notifyFailed ? [`notify_failed=${stats.notifyFailed}`] : []),
    ...(stats.notifyUnknown ? [`notify_unknown=${stats.notifyUnknown}`] : []),
    `feed_failed=${stats.feedFailed}`,
    `deferred=${stats.deferred}`,
    `status=${reasons.length > 0 ? "attention" : "clean"}`,
    `reasons=${reasons.length > 0 ? reasons.join(",") : "none"}`,
  ].join(" ");
}
