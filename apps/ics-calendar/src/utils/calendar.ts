import { ICalCalendar } from "ical-generator";
import { CALENDAR_CONFIG } from "../constants";
import type { Event } from "../types";
import { hashText } from "./etag";

// A generation-time DTSTAMP would change the ETag on every run. A fixed one is safe
// because the UID covers the title and dates, so a revised event gets a new UID.
const EVENT_STAMP = new Date("2026-01-01T00:00:00Z");

/** Same event and part, same UID: calendar apps match events by it. */
const createUid = async (
	event: Event,
	part: "whole" | "start" | "end",
): Promise<string> =>
	hashText(
		[
			event.start.toISOString(),
			event.end.toISOString(),
			part,
			event.fullTitle ?? event.title,
		].join("|"),
	);

/**
 * Creates an iCal calendar with event processing logic
 */
export async function createCalendarWithEvents(
	events: Event[],
): Promise<ICalCalendar> {
	const calendar = new ICalCalendar(CALENDAR_CONFIG);

	for (const event of events) {
		const diffTime = Math.abs(event.end.getTime() - event.start.getTime());
		// Both dates in the source are inclusive.
		const durationDays = diffTime / (1000 * 60 * 60 * 24) + 1;

		if (durationDays > 3) {
			// Format dates for split event summaries
			const startDateFormat = `${event.start.getMonth() + 1}. ${event.start.getDate().toString()}`;
			const endDateFormat = `${event.end.getMonth() + 1}. ${event.end.getDate().toString()}`;

			// Create start event
			const startEventEnd = new Date(event.start);
			startEventEnd.setDate(startEventEnd.getDate() + 1);

			calendar.createEvent({
				id: await createUid(event, "start"),
				stamp: EVENT_STAMP,
				description: event.fullTitle,
				start: event.start,
				end: startEventEnd,
				summary: `${event.title} 시작 (~${endDateFormat}.)`,
				allDay: true,
			});

			// Create end event
			const endEventEnd = new Date(event.end);
			endEventEnd.setDate(endEventEnd.getDate() + 1);

			calendar.createEvent({
				id: await createUid(event, "end"),
				stamp: EVENT_STAMP,
				description: event.fullTitle,
				start: event.end,
				end: endEventEnd,
				summary: `${event.title} 종료 (${startDateFormat}.~)`,
				allDay: true,
			});
		} else {
			// For all-day events, end date should be the day after
			const eventEnd = new Date(event.end);
			eventEnd.setDate(eventEnd.getDate() + 1);

			calendar.createEvent({
				id: await createUid(event, "whole"),
				stamp: EVENT_STAMP,
				description: event.fullTitle,
				start: event.start,
				end: eventEnd,
				summary: event.title,
				allDay: true,
			});
		}
	}

	return calendar;
}
