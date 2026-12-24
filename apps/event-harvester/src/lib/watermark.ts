/** NaN unless the id is entirely digits: a non-numeric id can start with a digit. */
function numericId(itemId: string): number {
  return /^\d+$/.test(itemId) ? Number(itemId) : Number.NaN;
}

/** True when the stored watermark already covers the item. Never true for a non-numeric id. */
export function isCovered(itemId: string, watermark: number): boolean {
  return numericId(itemId) <= watermark;
}

/**
 * Decides how far one run may advance a feed's watermark.
 *
 * The watermark stays below the lowest item that must be retried: without this, a failure
 * older than a later success is skipped forever, because the watermark jumps past it. Items
 * above it get re-read next run. A non-numeric id has no place in that order, so an item with
 * one never raises the watermark, and holds it where it is while the item must be read again.
 */
export class WatermarkTracker {
  private newestHandled = 0;
  private oldestRetry = Number.POSITIVE_INFINITY;
  private unorderedRetry: string | null = null;
  private cutShort = false;

  /** The item needs no further run: completed, already recorded, or given up. */
  handled(itemId: string): void {
    const id = numericId(itemId);
    if (Number.isFinite(id)) this.newestHandled = Math.max(this.newestHandled, id);
  }

  /** The item must be read from the feed again next run. */
  retry(itemId: string): void {
    if (Number.isNaN(numericId(itemId))) this.unorderedRetry ??= itemId;
    else this.retrySavedPlan(itemId);
  }

  /**
   * The item has a saved plan, which is resumed even when the feed is not read that far. A
   * non-numeric id therefore holds nothing: a plan that always fails would hold it forever.
   */
  retrySavedPlan(itemId: string): void {
    const id = numericId(itemId);
    if (Number.isFinite(id)) this.oldestRetry = Math.min(this.oldestRetry, id);
  }

  /** The run stopped with feed items unread, so nothing may advance. */
  stopEarly(): void {
    this.cutShort = true;
  }

  /** The id to store as the new watermark, or null to leave the stored one alone. */
  resolve(feedId: string): number | null {
    if (this.unorderedRetry !== null && this.newestHandled > 0) {
      console.warn(
        `[${feedId}] Watermark not advanced to ${this.newestHandled} because of failed item ${this.unorderedRetry} — it will be retried next run`,
      );
      return null;
    }
    const watermark = Math.min(this.newestHandled, this.oldestRetry - 1);
    if (watermark < this.newestHandled) {
      // Make the stall observable: an item that never succeeds pins the feed here forever.
      console.warn(
        `[${feedId}] Watermark held at ${watermark} instead of ${this.newestHandled} by failed item ${this.oldestRetry} — it will be retried next run`,
      );
    }
    return !this.cutShort && watermark > 0 ? watermark : null;
  }
}
