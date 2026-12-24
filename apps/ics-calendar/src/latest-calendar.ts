import { CACHE_CONFIG } from "./constants";
import { getEventsFromSite } from "./parser";
import type { Env } from "./types";
import { getAcademicYearsToFetch } from "./utils/academic-year";
import { createCalendarWithEvents } from "./utils/calendar";
import { generateEtag } from "./utils/etag";
import { deduplicateEvents } from "./utils/events";
import { log } from "./utils/logger";

type IcsMetadata = {
	updatedAt?: string;
	etag?: string;
};

type CalendarSnapshot = {
	ics: string;
	etag: string;
	updatedAt: string;
};

export type LatestCalendar = CalendarSnapshot & {
	/** The stored copy is past its TTL and could not be regenerated. */
	stale: boolean;
};

/**
 * Check if ICS cache is still valid (within 24 hours)
 */
const isCacheValid = (updatedAt: string | undefined): boolean => {
	if (!updatedAt) return false;
	const cacheTime = new Date(updatedAt).getTime();
	const now = Date.now();
	const ageMs = now - cacheTime;
	const maxAgeMs = CACHE_CONFIG.kvTtl * 1000;
	return ageMs < maxAgeMs;
};

/**
 * Extract ICS data from KV cache with metadata
 */
const extractKvData = async (
	ics: string,
	metadata: IcsMetadata | null,
): Promise<CalendarSnapshot> => ({
	ics,
	etag: metadata?.etag || (await generateEtag(ics)),
	updatedAt: metadata?.updatedAt || new Date().toISOString(),
});

/**
 * Generate ICS from site and save to KV. Throws only when generation fails.
 */
const generateAndSaveIcs = async (env: Env): Promise<CalendarSnapshot> => {
	log("info", "Generating ICS on-demand");
	const [current, previous] = getAcademicYearsToFetch(new Date());
	const [currentEvents, prevEvents] = await Promise.all([
		getEventsFromSite(current),
		getEventsFromSite(previous),
	]);
	const events = deduplicateEvents([...prevEvents, ...currentEvents]).sort(
		(a, b) => a.start.getTime() - b.start.getTime(),
	);

	if (!events || events.length === 0) {
		log("error", "No events parsed from site");
		throw new Error("No events found from site");
	}

	const calendar = await createCalendarWithEvents(events);
	const icsString = calendar.toString();
	const updatedAt = new Date().toISOString();
	const etag = await generateEtag(icsString);

	// The calendar is complete, so a failed write must not discard it
	try {
		await env.KNUE_CAL_KV.put("latest", icsString, {
			metadata: {
				updatedAt,
				etag,
			},
		});
		log("info", "ICS generated and saved to KV");
	} catch (err: unknown) {
		log("error", "Failed to store the generated ICS in KV", {
			error: err instanceof Error ? err.message : String(err),
		});
	}

	return { ics: icsString, etag, updatedAt };
};

/**
 * Return the calendar to serve: the stored copy while it is within its TTL, otherwise a
 * newly generated one, otherwise the expired copy marked `stale`.
 * Returns null when generation fails and nothing is stored. A KV read error is thrown.
 */
export async function loadLatestCalendar(
	env: Env,
): Promise<LatestCalendar | null> {
	const { value: kvIcs, metadata: kvMetadata } =
		await env.KNUE_CAL_KV.getWithMetadata<IcsMetadata>("latest", "text");

	if (kvIcs && isCacheValid(kvMetadata?.updatedAt)) {
		log("info", "Serving ICS file from KV cache (within 24 hours)");
		return { ...(await extractKvData(kvIcs, kvMetadata)), stale: false };
	}

	if (kvIcs) {
		log("info", "KV cache is stale, regenerating ICS");
	} else {
		log("info", "KV cache is empty, generating ICS");
	}
	try {
		return { ...(await generateAndSaveIcs(env)), stale: false };
	} catch (_genErr: unknown) {
		if (!kvIcs) {
			log("error", "ICS generation failed and no cache available");
			return null;
		}
		log("warn", "ICS generation failed, serving stale cache as fallback");
		return { ...(await extractKvData(kvIcs, kvMetadata)), stale: true };
	}
}
