import { expect, it, vi } from "vitest";
import { getEventsFromSite } from "../src/parser";
import { createCalendarWithEvents } from "../src/utils/calendar";
import { deduplicateEvents } from "../src/utils/events";

it.each(["04 . 06", "04 . 06 - 04 . 12"])(
	"keeps distinct rows with the same shortened title on %s",
	async (date) => {
		const prefix = "A".repeat(42);
		const first = `${prefix} East`;
		const second = `${prefix} West`;
		const rows = [first, second, first]
			.map((title) => `<tr><td>${date}</td><td>${title}</td></tr>`)
			.join("");
		vi.stubGlobal(
			"fetch",
			async () => new Response(`<table class="more_year">${rows}</table>`),
		);
		const events = await getEventsFromSite(2026).finally(() =>
			vi.unstubAllGlobals(),
		);
		const render = async (rows: typeof events) =>
			(await createCalendarWithEvents(deduplicateEvents(rows))).events();

		const parts = date.includes("-") ? 2 : 1;
		const output = await render(events);
		expect(output).toHaveLength(parts * 2);
		expect(output.map((event) => event.description()?.plain)).toEqual(
			[first, second].flatMap((title) => Array(parts).fill(title)),
		);
		const ids = output.map((event) => event.id());
		expect(new Set(ids).size).toBe(parts * 2);
		const reversed = await render([events[1], events[0]]);
		expect(reversed.map((event) => event.id())).toEqual([
			...ids.slice(parts),
			...ids.slice(0, parts),
		]);

		// Repeating the same row alone must keep the legacy UID and summary.
		const repeated = await render([events[0], events[2]]);
		const legacy = await render([
			{ start: events[0].start, end: events[0].end, title: `${prefix}...` },
		]);
		expect(repeated.map(String)).toEqual(legacy.map(String));
		expect(output.slice(0, parts).map((event) => event.summary())).toEqual(
			legacy.map((event) => event.summary()),
		);
	},
);

it("keeps the one-day UID when a matching winter fallback disappears", async () => {
	const start = new Date("2025-12-23");
	const end = new Date("2026-03-02");
	const prefix = "A".repeat(42);
	const title = `${prefix}...`;
	const single = { title, fullTitle: `${prefix} Single`, start, end: start };
	const winter = { ...single, fullTitle: `${prefix} Winter` };
	const range = { ...winter, end };
	const legacy = await createCalendarWithEvents(
		deduplicateEvents([winter, single, range]),
	);
	const current = await createCalendarWithEvents(
		deduplicateEvents([{ ...winter, possibleEnd: end }, single, range]),
	);
	expect(current.events().map((event) => event.id())).toEqual(
		legacy
			.events()
			.slice(1)
			.map((event) => event.id()),
	);
});
