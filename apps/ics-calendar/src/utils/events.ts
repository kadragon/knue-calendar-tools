import type { Event } from "../types";

const displayKey = (event: Event) =>
	`${event.title}|${event.start.getTime()}|${event.end.getTime()}`;

export function deduplicateEvents(events: Event[]): Event[] {
	const titlesByDisplay = new Map<string, Set<string>>();
	const unique = events.filter((event) => {
		const key = displayKey(event);
		const titles = titlesByDisplay.get(key) ?? new Set<string>();
		const title = event.fullTitle ?? event.title;
		if (titles.has(title)) return false;
		titles.add(title);
		titlesByDisplay.set(key, titles);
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
