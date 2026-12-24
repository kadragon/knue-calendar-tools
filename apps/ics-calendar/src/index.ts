import { CACHE_CONFIG, CACHE_KEY } from "./constants";
import { type LatestCalendar, loadLatestCalendar } from "./latest-calendar";
import type { Env } from "./types";
import { log } from "./utils/logger";
import { getCacheStatus } from "./utils/status";

const cacheRequest = new Request(CACHE_KEY);

const buildIcsResponse = (
	{ ics, etag, stale }: LatestCalendar,
	lastModified: string,
): Response => {
	// If serving stale data, use a much shorter cache duration
	const maxAge = stale ? 60 : CACHE_CONFIG.maxAge;
	return new Response(ics, {
		headers: {
			"content-type": "text/calendar; charset=utf-8",
			"cache-control": `public, max-age=${maxAge}`,
			"content-disposition": 'attachment; filename="events.ics"',
			etag,
			"last-modified": lastModified,
		},
	});
};

const buildNotModifiedResponse = (
	etag: string,
	lastModified: string | null,
): Response => {
	const headers = new Headers({ etag });
	if (lastModified) headers.set("last-modified", lastModified);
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
				const ifNoneMatch = req.headers.get("if-none-match");

				const cachedResponse = await caches.default.match(cacheRequest);
				if (cachedResponse) {
					const cachedEtag = cachedResponse.headers.get("etag");
					if (cachedEtag && ifNoneMatch === cachedEtag) {
						log("info", "Returning 304 Not Modified (HTTP cache hit)");
						return buildNotModifiedResponse(
							cachedEtag,
							cachedResponse.headers.get("last-modified"),
						);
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

				const lastModified = new Date(calendar.updatedAt).toUTCString();

				if (ifNoneMatch === calendar.etag) {
					log("info", "Returning 304 Not Modified");
					return buildNotModifiedResponse(calendar.etag, lastModified);
				}

				const icsResponse = buildIcsResponse(calendar, lastModified);
				await caches.default.put(cacheRequest, icsResponse.clone());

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
