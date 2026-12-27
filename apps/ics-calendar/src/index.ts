import { CACHE_CONFIG, CACHE_KEY } from "./constants";
import { type LatestCalendar, loadLatestCalendar } from "./latest-calendar";
import type { Env } from "./types";
import { matchesIfNoneMatch } from "./utils/etag";
import { log } from "./utils/logger";
import { getCacheStatus } from "./utils/status";

const cacheRequest = new Request(CACHE_KEY);

const buildIcsResponse = ({
	ics,
	etag,
	updatedAt,
	stale,
}: LatestCalendar): Response => {
	// If serving stale data, use a much shorter cache duration
	const maxAge = stale ? 60 : CACHE_CONFIG.maxAge;
	return new Response(ics, {
		headers: {
			"content-type": "text/calendar; charset=utf-8",
			"cache-control": `public, max-age=${maxAge}`,
			"content-disposition": 'attachment; filename="events.ics"',
			etag,
			...(updatedAt && { "last-modified": new Date(updatedAt).toUTCString() }),
		},
	});
};

/** Without cache-control, a client keeps the lifetime of the 200 it stored earlier. */
const buildNotModifiedResponse = (icsResponse: Response): Response => {
	const headers = new Headers();
	for (const name of ["etag", "last-modified", "cache-control"]) {
		const value = icsResponse.headers.get(name);
		if (value) headers.set(name, value);
	}
	return new Response(null, { status: 304, headers });
};

export default {
	async fetch(req: Request, env: Env, _ctx: ExecutionContext) {
		try {
			const url = new URL(req.url);
			if (url.pathname === "/status.json") {
				return Response.json(await getCacheStatus(env), {
					headers: {
						"content-type": "application/json; charset=utf-8",
						"cache-control": "no-store",
					},
				});
			}
			if (url.pathname.endsWith(".ics")) {
				// A 304 is only valid for GET and HEAD
				const ifNoneMatch = ["GET", "HEAD"].includes(req.method)
					? req.headers.get("if-none-match")
					: null;

				// The calendar may still be in KV, so a failed cache read counts as a miss
				let cachedResponse: Response | undefined;
				try {
					cachedResponse = await caches.default.match(cacheRequest);
				} catch (err: unknown) {
					log("error", "Failed to read the ICS response from the HTTP cache", {
						error: err instanceof Error ? err.message : String(err),
					});
				}
				if (cachedResponse) {
					const cachedEtag = cachedResponse.headers.get("etag");
					if (cachedEtag && matchesIfNoneMatch(ifNoneMatch, cachedEtag)) {
						log("info", "Returning 304 Not Modified (HTTP cache hit)");
						return buildNotModifiedResponse(cachedResponse);
					}
					log("info", "Serving ICS file from HTTP cache");
					return cachedResponse;
				}

				const calendar = await loadLatestCalendar(env);
				if (!calendar) {
					return new Response("Calendar not available yet", {
						status: 503,
						headers: { "retry-after": "3600" },
					});
				}

				// The calendar is ready, so a failed cache write must not turn it into a 500
				try {
					await caches.default.put(cacheRequest, buildIcsResponse(calendar));
				} catch (err: unknown) {
					log("error", "Failed to store the ICS response in the HTTP cache", {
						error: err instanceof Error ? err.message : String(err),
					});
				}

				const icsResponse = buildIcsResponse(calendar);
				if (matchesIfNoneMatch(ifNoneMatch, calendar.etag)) {
					log("info", "Returning 304 Not Modified");
					return buildNotModifiedResponse(icsResponse);
				}

				log("info", "Serving ICS file");
				return icsResponse;
			}
			log("info", "Path not found", { path: url.pathname });
			return new Response("Not found", { status: 404 });
		} catch (err: unknown) {
			const message = err instanceof Error ? err.message : String(err);
			const stack = err instanceof Error ? err.stack : undefined;
			log("error", "Error in fetch handler", { error: message, stack });
			return new Response("Internal server error", { status: 500 });
		}
	},
};
