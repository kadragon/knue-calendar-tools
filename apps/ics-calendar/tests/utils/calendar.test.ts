import { describe, expect, it, vi } from "vitest";
import { createCalendarWithEvents } from "../../src/utils/calendar";
import { mockEvents, mockLongEvent } from "../helpers/mocks";

describe("Calendar Utility", () => {
	it("should create calendar with basic events", async () => {
		const calendar = await createCalendarWithEvents(mockEvents);

		expect(calendar.name()).toBe("한국교원대학교 학사 일정");
		expect(calendar.timezone()).toBe("Asia/Seoul");

		const events = calendar.events();
		// mockEvents has 3 events, but one gets split because it's >3 days (기말고사 기간)
		expect(events).toHaveLength(4); // 개강일(1) + 중간고사(1) + 기말고사 기간 split(2)
	});

	it("should create single event for short duration events", async () => {
		const shortEvent = mockEvents[0]; // Single day event
		const calendar = await createCalendarWithEvents([shortEvent]);

		const events = calendar.events();
		expect(events).toHaveLength(1);

		const event = events[0];
		expect(event.summary()).toBe("개강일");
		expect(event.allDay()).toBe(true);
	});

	it("should split long duration events into start and end events", async () => {
		const calendar = await createCalendarWithEvents([mockLongEvent]);

		const events = calendar.events();
		expect(events).toHaveLength(2); // Split into start and end events

		const startEvent = events[0];
		const endEvent = events[1];

		expect(startEvent.summary()).toBe("여름방학 시작 (~8. 30.)");
		expect(endEvent.summary()).toBe("여름방학 종료 (6. 20.~)");

		// Both should be all-day events
		expect(startEvent.allDay()).toBe(true);
		expect(endEvent.allDay()).toBe(true);
	});

	it("should handle events with exactly 3 days duration", async () => {
		const threeDayEvent = {
			start: new Date("2024-06-01"),
			end: new Date("2024-06-03"),
			title: "3일 이벤트",
		};

		const calendar = await createCalendarWithEvents([threeDayEvent]);
		const events = calendar.events();

		// 3 days or less should be single event
		expect(events).toHaveLength(1);
		expect(events[0].summary()).toBe("3일 이벤트");
	});

	it("should handle events with more than 3 days duration", async () => {
		const fourDayEvent = {
			start: new Date("2024-06-01"),
			end: new Date("2024-06-05"),
			title: "4일 이벤트",
		};

		const calendar = await createCalendarWithEvents([fourDayEvent]);
		const events = calendar.events();

		// More than 3 days should be split
		expect(events).toHaveLength(2);
	});

	it("splits a four-day event including its final day", async () => {
		const calendar = await createCalendarWithEvents([
			{
				title: "Exam",
				start: new Date("2026-04-29"),
				end: new Date("2026-05-02"),
			},
		]);

		expect(calendar.events().map((event) => event.summary())).toEqual([
			"Exam 시작 (~5. 2.)",
			"Exam 종료 (4. 29.~)",
		]);
	});

	it("keeps the source dates when the host is west of UTC", async () => {
		vi.stubEnv("TZ", "America/Los_Angeles");
		try {
			const calendar = await createCalendarWithEvents([
				mockEvents[0],
				mockLongEvent,
			]);
			const ics = calendar.toString();
			expect(ics).toContain("DTSTART;VALUE=DATE:20240301");
			expect(ics).toContain("DTEND;VALUE=DATE:20240302");
			expect(ics).toContain("DTSTART;VALUE=DATE:20240620");
			expect(ics).toContain("DTEND;VALUE=DATE:20240831");
			expect(ics).toContain("여름방학 시작 (~8. 30.)");
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it("should handle empty events array", async () => {
		const calendar = await createCalendarWithEvents([]);

		expect(calendar.events()).toHaveLength(0);
		expect(calendar.name()).toBe("한국교원대학교 학사 일정");
	});

	it("should format end date correctly in start event summary", async () => {
		const testEvent = {
			start: new Date("2024-03-01"),
			end: new Date("2024-08-15"),
			title: "테스트 기간",
		};

		const calendar = await createCalendarWithEvents([testEvent]);
		const events = calendar.events();

		const startEvent = events[0];
		expect(startEvent.summary()).toBe("테스트 기간 시작 (~8. 15.)");

		const endEvent = events[1];
		expect(endEvent.summary()).toBe("테스트 기간 종료 (3. 1.~)");
	});

	it("keeps separate UIDs for matching titles and starts with different deadlines", async () => {
		const calendar = await createCalendarWithEvents(
			["2026-04-21", "2026-04-22"].map((end) => ({
				title: "Registration",
				start: new Date("2026-04-20"),
				end: new Date(end),
			})),
		);

		const events = calendar.events();
		expect(events).toHaveLength(2);
		expect(events[0].id()).not.toBe(events[1].id());
	});

	it("should give each event the same UID on every generation", async () => {
		const uids = async () =>
			(await createCalendarWithEvents([...mockEvents, mockLongEvent]))
				.events()
				.map((event) => event.id());

		const first = await uids();

		expect(await uids()).toEqual(first);
		// 2 short events and 2 split ones: the parts of a split must differ too
		expect(new Set(first).size).toBe(6);
	});
});
