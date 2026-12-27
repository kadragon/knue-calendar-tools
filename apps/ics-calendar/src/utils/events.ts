import type { Event } from "../types";

const displayKey = (event: Event) =>
	`${event.title}|${event.start.getTime()}|${event.end.getTime()}`;

export function deduplicateEvents(events: Event[]): Event[] {
	const titlesByDisplay = new Map<string, Set<string>>();
	// UID selection must see the same title collisions as the original feed,
	// even when a confirmed winter range replaces its one-day fallback.
	for (const event of events) {
		const key = displayKey(event);
		const titles = titlesByDisplay.get(key) ?? new Set<string>();
		titles.add(event.fullTitle ?? event.title);
		titlesByDisplay.set(key, titles);
	}

	const seen = new Set<string>();
	const unique = events.filter((event) => {
		const title = event.fullTitle ?? event.title;
		// Only discard the annual one-day fallback when the next March view
		// confirms both endpoints. An actual single-day row has no possibleEnd.
		const possibleEnd = event.possibleEnd;
		if (
			possibleEnd &&
			events.some(
				(other) =>
					(other.fullTitle ?? other.title) === title &&
					other.start.getTime() === event.start.getTime() &&
					other.end.getTime() === possibleEnd.getTime(),
			)
		) {
			return false;
		}
		const key = JSON.stringify([displayKey(event), title]);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});

	// Only collisions need the full title in the UID and description.
	// Keep existing subscriptions unchanged for all other shortened titles.
	return unique.map((event) => {
		if (event.fullTitle && titlesByDisplay.get(displayKey(event))?.size === 1) {
			const { fullTitle, ...shortened } = event;
			return shortened;
		}
		return event;
	});
}
