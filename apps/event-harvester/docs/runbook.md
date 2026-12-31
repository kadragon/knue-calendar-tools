# Harvester Runbook

Run commands from `apps/event-harvester`. Use Node.js 22.19.0 or newer and
the Cloudflare CLI (`cf`) installed by `npm ci`. The staging environment has a separate Worker and Durable
Object with its schedule disabled. The production Worker runs every 15 minutes.

## Production deployment

Cloudflare Workers Builds watches `apps/event-harvester/*` on `main` independently of
GitHub CI. From `apps/event-harvester` it runs `npm ci`, `npm run typecheck`,
`npm test` and `npm run build` on Node.js 22. If all checks pass, the pinned
local CLI runs `cf deploy --no-provision` for the harvester production Worker only.
The pipeline skips previews, staging and migrations. Obtain explicit approval before
manually importing state or running a migration.

Before manual recovery or rollback, pause automatic deployments for the
harvester, wait for pending builds to finish and [stop the schedule](#stopping-a-schedule).
Use a known-good revision and follow the [cutover and rollback steps](#state-initialization-and-production-cutover).
Resume automatic deployments only after reconciling state and Calendar events
and merging the fix or revert into `main` with the intended schedule.

## Settings

| Setting | Purpose |
| --- | --- |
| `AI_GATEWAY_URL` | Full provider-native URL ending in `/openai/chat/completions` |
| `AI_GATEWAY_TOKEN` | Token for the authenticated gateway |
| `OPENAI_MODEL` | OpenAI model with image and structured output support |
| `GOOGLE_CALENDAR_ID` | Calendar shared with the service account |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Service account credentials as a single JSON string |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_USER_ID` | Optional notification destination |
| `STATE_IMPORT_TOKEN` | Temporary secret enabling the snapshot endpoint |
| `SIMILARITY_THRESHOLD`, `LOOKBACK_DAYS` | Optional matching overrides, defaulting to 0.85 and 60 |

Configure the OpenAI API key as BYOK in AI Gateway. Set credentials as Worker
secrets in the intended environment and use separate test credentials and a
separate Google Calendar for staging. For example, run
`npm exec -- cf workers secrets update AI_GATEWAY_TOKEN --worker knue-event-harvester-staging`
and enter the staging value at the prompt.

## Local and staging verification

Run `npm run test:coverage` for local scheduled runs with stubbed services. For a
manual local run, supply test settings in an ignored `.dev.vars` and start
`npm run dev` (or `npm run dev -- --mode staging` with `.dev.vars.staging`).
Initialize the local Durable Object using the import endpoint, then invoke
the scheduled handler with `curl --fail-with-body http://localhost:8787/cdn-cgi/local/scheduled`.
The handler requires test credentials and an initialized snapshot. Use the
port printed at startup if 8787 is busy.

Run `npm run build` and `npm run build:staging` to check both configurations
without uploading either Worker. The staging dry run must name
`knue-event-harvester-staging` as the owner of `HARVEST_STATE`.

For staging, use `npm run deploy -- --mode staging` after configuring the staging
settings. Initialize the staging state, then set the staging branch of `triggers` in
`cloudflare.config.ts` to a list with one `triggers.scheduled({ schedule: "*/15 * * * *" })`
entry and deploy staging again. Confirm one scheduled run with the
test calendar, including a bulletin with an image. After the check, remove the live staging cron
as described below and restore the staging branch of `triggers` to `[]`.

## Stopping a schedule

With cf 1.4.0, `triggers: []` skips the schedule update. A redeploy with this
setting leaves any existing cron running. Before recovery, rollback or ending
a staging check, select the exact Worker in the Cloudflare dashboard
(`knue-event-harvester-staging` for staging, `knue-event-harvester` for production).
Under Settings → Triggers → Cron Triggers, remove its schedule. Confirm the list is
empty, allow the change to propagate and wait for any active run to finish.
Keep that mode's `triggers` empty in the config until ready to resume.

## Reading the end-of-run log

Each completed run logs one line made only of counts and fixed reason codes:

`Harvest summary created=0 processed=0 rss_failed=0 item_failed=0 feed_failed=0 deferred=0 status=clean reasons=none`

- `created=0` with `status=clean` means no failure or deferral was observed. It does not prove every source notice reached the harvester.
- `status=attention` lists the observed reasons. In addition to the Telegram and AI Gateway codes below, look for `rss_failed` (feed fetch or parse), `item_failed` (a notice or saved plan failed this run), `feed_failed` (any other feed-level error), `deferred` (left for the next run by the attempt or time budget).
- Counts stay visible when some events were created. When AI Gateway returns 401 or 403, the summary includes an extra `ai_auth_failed` count and reason. Each affected post counts once, separately from `item_failed`.

### Telegram alerts after Calendar completion

For a configured destination, either count below sets `status=attention`.
Counts are per alert. Missing optional Telegram settings only produce a warning.

- `notify_failed` counts explicit rejections (including `ok: false`), HTTP 4xx
  except 408, and alerts the run had no time to send.
- `notify_unknown` means delivery could not be confirmed, for example after
  a timeout, HTTP 5xx or an unreadable response. The message may have arrived.

Look for `[Telegram] item=… event=… outcome=…` in the same run. The event number
starts at one among confirmed events for that post. Check Calendar and the
destination chat before considering manual follow-up. The Worker never retries
these alerts. Leave the processed record and watermark intact. A later clean
run does not establish delivery of an earlier alert.

### AI Gateway authentication failure

If new notices stop appearing, search Workers Logs for `ai_auth_failed`. A run with one affected image post logs lines like these:

```text
Failed to process item 70 (feed=bbs28) — Announcement image extraction failed; retry the post cause=HTTP 401 type=image/png bytes=8
Harvest summary created=0 processed=0 rss_failed=0 item_failed=0 ai_auth_failed=1 feed_failed=0 deferred=0 status=attention reasons=ai_auth_failed
```

For text posts, look for `generateSummary failed — AI Gateway request failed (401)` or `generateEventInfos failed — AI Gateway request failed (403)`. Either status can occur at any stage.

Replace the provider key stored in AI Gateway. The next scheduled run retries automatically while the notice is still in the feed and within the normal age window. No state reset is needed. The affected feed keeps its watermark, and these failures never consume the per-item parse budget, discard the image or create an event with a fallback summary. Confirm that `ai_auth_failed` disappears on the next run that processes notices.

## State initialization and production cutover

Production started with the `bbs28` watermark set to `84558`, the last processed
ID at cutover. The legacy SQLite records and failure counts were left in the
legacy database. The bootstrap snapshot was:

```json
{"version":1,"records":[],"watermarks":[{"feedId":"bbs28","id":84558}],"failures":[]}
```

For staging or recovery with a new Durable Object, follow
[Stopping a schedule](#stopping-a-schedule) before deploying the target
environment with its trigger list temporarily set to `[]`. Enable `workersDev` temporarily if
needed and set a unique `STATE_IMPORT_TOKEN` secret. Select the watermark for the
intended environment. An isolated staging calendar can use empty `records`,
`watermarks`, and `failures` arrays. For recovery, use the latest confirmed
watermark and available state.

Write `Authorization: Bearer ...` to a private `data/import.headers` file and
save the snapshot to `data/import.json`. Use the intended Worker's exact URL in
`worker_url`. The endpoint accepts snapshots up to 4 MiB and returns import
counts. Repeating the same normalized snapshot is safe.

```sh
curl --fail-with-body --header @data/import.headers \
  --header 'Content-Type: application/json' --data-binary @data/import.json \
  "$worker_url/__migration/state"
curl --fail-with-body --header @data/import.headers "$worker_url/__migration/state"
```

Compare the returned counts with the snapshot. Remove the import token and
restore the environment's intended `workersDev` setting. Before enabling a
replacement production schedule, stop the previous scheduler and wait for its
last run to finish. Restore the production schedule to `*/15 * * * *` and
deploy production explicitly with `npm run deploy -- --no-provision`.
Confirm the actual trigger and first scheduled run in Cloudflare, check Calendar
and Telegram output, and verify the ICS subscription and status route.

For rollback, follow [Stopping a schedule](#stopping-a-schedule).
Reconcile Calendar events and processed state before restarting the legacy cron.
A code rollback leaves Durable Object state and already created calendar events
in place.
