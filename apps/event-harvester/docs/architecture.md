# Architecture

## Execution and state

`src/worker.ts` registers a scheduled handler and acquires an expiring lease from
the job's `HarvestState` Durable Object. Network calls run in the scheduled
Worker. Short Durable Object methods validate the lease and update strongly
consistent key-value state. Import creates the initial state, with a digest and
counts to support safe retries.

| State | Keying | Purpose |
| --- | --- | --- |
| Processed record | Feed and post ID | Skip posts previously processed or matched |
| Watermark | Feed ID | Skip IDs below the last safely completed point |
| Failure count | Feed and post ID | Track repeated item-specific extraction failures |
| Pending plan | Feed and post ID | Resume calendar writes using the original prepared events |

A legacy snapshot includes processed records, watermarks, and failure counts.
The read-only exporter normalizes the old unqualified bulletin keys.
The authenticated import endpoint accepts the first snapshot atomically and treats
the same snapshot as an idempotent retry.

## Event flow

1. Load persisted plans and resume them, even after their posts leave the feed.
2. Parse the RSS and skip completed items. Send relevant KNUE image attachments
   through AI Gateway for extraction when present. Skip empty, unsupported or
   oversized images. If the gateway rejects the image input (400, 413, 415, 422)
   or the model refuses or filters it, extract events and summarize from the title
   and body. Temporary download or OCR failures leave the post retryable.
3. Check historical similarity, split long events, and save the complete write
   plan before the first Google Calendar insert. When a split event ends earlier in
   the day than it starts, its start part marks only the start time and its end part
   only the end time. Saved plans get the same correction when they are resumed.
   An event with only an end time starts at that time on a single day and at
   midnight on two or three days. When it is split, only its end part is timed.
   An event with only a start time ends at that time on its last day. When it is
   split, only its start part is timed.
4. Submit stable IDs derived from the feed, post, and persisted event order.
   Reconcile a duplicate-ID response with the exact event and its private source
   metadata. Persist confirmed results after each insert. On retry, skip unconfirmed
   events already matched by another post, keeping each original plan index for
   stable IDs. A listed event with the planned ID still requires conflict reconciliation.
5. Atomically record completion and clear pending state. Send Telegram notifications
   after completion. Each alert gets at most one attempt within the remaining
   run budget. Report failed and unconfirmed alerts separately in the run
   summary without reopening the plan or holding back the watermark.
6. Advance the watermark only past handled items. A failed post without a numeric
   ID leaves it unchanged for that run, unless its plan was already saved when the
   run started. A state call that fails for one post fails only that post. Runtime
   or item budget exhaustion defers work. Retry older pending plans first and
   reserve part of the run for new RSS items.

## Integrations

| Module | Service |
| --- | --- |
| `src/lib/ai.ts` | Authenticated AI Gateway OpenAI Chat Completions using BYOK |
| `src/lib/calendar.ts` | Calendar v3 REST and service account JWT signing with WebCrypto |
| `src/lib/telegram.ts` | Telegram Bot API |
| `src/lib/knue.ts` | KNUE site requests: RSS feed and announcement images |
| `src/lib/rss.ts` | KNUE 행사세미나 RSS (board 28) parsing |
