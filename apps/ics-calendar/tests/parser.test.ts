import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REQUEST_CONFIG } from "../src/constants";
import { getEventsFromSite } from "../src/parser";
import { mockHtmlResponse } from "./helpers/mocks";

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
	vi.restoreAllMocks();
	fetchMock.mockReset();
	vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("Parser", () => {
	it("should parse events from HTML response", async () => {
		fetchMock.mockResolvedValue(new Response(mockHtmlResponse));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(2); // Should filter out holidays and 수업보강
		expect(events[0].title).toBe("개강일");
		expect(events[1].title).toBe("중간고사");
	});

	it("should filter out holidays", async () => {
		const htmlWithHoliday = `
      <table class="more_year">
        <tbody>
          <tr><td>01 . 01</td><td>신정</td></tr>
          <tr>
            <td>05 . 05</td>
            <td><a href="#">어린이날</a></td>
          </tr>
          <tr>
            <td>05 . 10</td>
            <td><a href="#">정상 이벤트</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlWithHoliday));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(1);
		expect(events[0].title).toBe("정상 이벤트");
	});

	it("should filter out 수업보강 events", async () => {
		const htmlWithMakeup = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>04 . 01</td>
            <td><a href="#">수업보강</a></td>
          </tr>
          <tr>
            <td>04 . 02</td>
            <td><a href="#">정상 이벤트</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlWithMakeup));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(1);
		expect(events[0].title).toBe("정상 이벤트");
	});

	it("should handle events with end dates", async () => {
		fetchMock.mockResolvedValue(new Response(mockHtmlResponse));

		const events = await getEventsFromSite(2024);
		const midtermEvent = events.find((e) => e.title === "중간고사");

		expect(midtermEvent).toBeDefined();
		expect(midtermEvent?.start).toEqual(new Date("2024-05-15"));
		expect(midtermEvent?.end).toEqual(new Date("2024-05-17"));
	});

	it("should handle events without end dates", async () => {
		fetchMock.mockResolvedValue(new Response(mockHtmlResponse));

		const events = await getEventsFromSite(2024);
		const startEvent = events.find((e) => e.title === "개강일");

		expect(startEvent).toBeDefined();
		expect(startEvent?.start).toEqual(new Date("2024-03-01"));
		expect(startEvent?.end).toEqual(new Date("2024-03-01"));
	});

	it("should handle cross-year academic calendar", async () => {
		const htmlCrossYear = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>01 . 15 - 02 . 28</td>
            <td><a href="#">겨울방학</a></td>
          </tr>
          <tr>
            <td>03 . 01</td>
            <td><a href="#">개강일</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlCrossYear));

		const events = await getEventsFromSite(2024);

		// Winter break should be in 2025 (next year for academic calendar)
		const winterBreak = events.find((e) => e.title === "겨울방학");
		expect(winterBreak?.start.getFullYear()).toBe(2025);

		// Spring semester start should be in 2024
		const springStart = events.find((e) => e.title === "개강일");
		expect(springStart?.start.getFullYear()).toBe(2024);
	});

	it("skips impossible starts while keeping valid rows", async () => {
		fetchMock.mockResolvedValue(
			new Response(`
      <table class="more_year"><tbody>
        <tr><td>04 . 31</td><td>Overflow</td></tr>
        <tr><td>13 . 01</td><td>Invalid month</td></tr>
        <tr><td>02 . 29</td><td>Non-leap year</td></tr>
        <tr><td>04 . 30</td><td>Valid</td></tr>
      </tbody></table>
    `),
		);

		const events = await getEventsFromSite(2024);

		expect(events.map((event) => event.title)).toEqual(["Valid"]);
	});

	it.each([
		// The year table lists March to the next February; the month table is that of March.
		[2025, "more_month", "12 . 23 - 03 . 02", "2024-12-23", "2025-03-02"],
		[2024, "more_month", "02 . 29 - 03 . 01", "2024-02-29", "2024-03-01"],
		[2024, "more_year", "04 . 09 - 04 . 07", "2024-04-09", "2024-04-09"],
		[2024, "more_year", "04 . 09 - 04 . 01", "2024-04-09", "2024-04-09"],
		[2024, "more_year", "04 . 30 - 04 . 31", "2024-04-30", "2024-04-30"],
		[2024, "more_year", "02 . 28 - 03 . 01", "2025-02-28", "2025-03-01"],
		[2025, "more_month", "02 . 28 - 03 . 01", "2025-02-28", "2025-03-01"],
		[2024, "more_year", "12 . 16 - 01 . 03", "2024-12-16", "2025-01-03"],
		[2024, "more_year", "01 . 20 - 02 . 28", "2025-01-20", "2025-02-28"],
		[2025, "more_month", "03 . 04 - 03 . 10", "2025-03-04", "2025-03-10"],
	])(
		"should date a range on the %i page (%s, %s) from %s to %s",
		async (year, tableClass, range, start, end) => {
			fetchMock.mockResolvedValue(
				new Response(`
      <table class="table ${tableClass}">
        <tbody><tr><td>${range}</td><td>새내기 미리배움터</td></tr></tbody>
      </table>
      <table class="table more_year"><tbody></tbody></table>
    `),
			);

			const events = await getEventsFromSite(year);

			expect(events).toEqual([
				{
					start: new Date(start),
					end: new Date(end),
					title: "새내기 미리배움터",
				},
			]);
		},
	);

	it("should throw on network error", async () => {
		fetchMock.mockRejectedValue(new Error("Network error"));

		await expect(getEventsFromSite(2024)).rejects.toThrow("Network error");
		expect(fetchMock).toHaveBeenCalledTimes(1); // Should be called once, no retry
	});

	it("should throw on an HTTP error status", async () => {
		fetchMock.mockResolvedValue(new Response("down", { status: 500 }));

		await expect(getEventsFromSite(2024)).rejects.toThrow("HTTP 500");
	});

	it("should abort a site request that exceeds the timeout", async () => {
		const timeout = vi
			.spyOn(AbortSignal, "timeout")
			.mockReturnValue(AbortSignal.abort(new Error("timed out")));
		fetchMock.mockImplementation(async (_url, init) => {
			init?.signal?.throwIfAborted();
			return new Response(mockHtmlResponse);
		});

		await expect(getEventsFromSite(2024)).rejects.toThrow("timed out");
		expect(timeout).toHaveBeenCalledWith(REQUEST_CONFIG.timeoutMs);
	});

	it("should skip events with missing start date", async () => {
		const htmlMissingDate = `
      <table class="more_year">
        <tbody>
          <tr>
            <td></td>
            <td><a href="#">이벤트 무효</a></td>
          </tr>
          <tr>
            <td>03 . 01</td>
            <td><a href="#">정상 이벤트</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlMissingDate));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(1);
		expect(events[0].title).toBe("정상 이벤트");
	});

	it.each([
		["no table", "<div>Not a table</div>"],
		[
			"only another table",
			"<table><tbody><tr><td>점검 중</td></tr></tbody></table>",
		],
	])("should throw when the page has %s", async (_case, html) => {
		fetchMock.mockResolvedValue(new Response(html));

		await expect(getEventsFromSite(2024)).rejects.toThrow("year table");
	});

	it("should return no events for a year the site has not published", async () => {
		// The site answers such a year with both tables and no rows
		fetchMock.mockResolvedValue(
			new Response(`
      <table class="knue_calendar"><tbody><tr><td>03 . 04</td><td>Calendar UI</td></tr></tbody></table>
      <table class="table responsive more_month"><tbody></tbody></table>
      <table class="table more_year"><tbody></tbody></table>
    `),
		);

		await expect(getEventsFromSite(2035)).resolves.toEqual([]);
	});

	it("should handle events with missing title gracefully", async () => {
		const htmlMissingTitle = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>03 . 01</td>
            <td><a href="#"></a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlMissingTitle));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(0);
	});

	it("filters holidays and makeup classes before truncating titles", async () => {
		const prefix = "A".repeat(42);
		fetchMock.mockResolvedValue(
			new Response(`
      <table class="more_year"><tbody>
        <tr><td>03 . 01</td><td>${prefix} 수업보강</td></tr>
        <tr><td>05 . 05</td><td>${prefix} 어린이날</td></tr>
        <tr><td>05 . 06</td><td>${prefix} Workshop</td></tr>
      </tbody></table>
    `),
		);

		const events = await getEventsFromSite(2024);

		expect(events.map((event) => event.title)).toEqual([`${prefix}...`]);
	});

	it("keeps a supplementary character at the title cutoff intact", async () => {
		const prefix = "가".repeat(41);
		fetchMock.mockResolvedValue(
			new Response(
				`<table class="more_year"><tr><td>04 . 10</td><td>${prefix}📚 Workshop</td></tr></table>`,
			),
		);

		const [event] = await getEventsFromSite(2026);

		expect(event.title).toBe(`${prefix}📚...`);
	});

	it("should truncate long titles", async () => {
		const longTitle = "A".repeat(50); // Longer than 45 chars
		const htmlLongTitle = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>03 . 01</td>
            <td><a href="#">${longTitle}</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlLongTitle));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(1);
		expect(events[0].title).toBe(`${longTitle.substring(0, 42)}...`);
	});

	it("should handle events with missing start date gracefully", async () => {
		const htmlMissingStart = `
      <table class="more_year">
        <tbody>
          <tr>
            <td></td>
            <td><a href="#">이벤트</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlMissingStart));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(0);
	});

	it("should handle events with missing end date gracefully", async () => {
		const htmlMissingEnd = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>03 . 01</td>
            <td><a href="#">이벤트</a></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlMissingEnd));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(1);
		expect(events[0].title).toBe("이벤트");
		expect(events[0].start).toEqual(new Date("2024-03-01"));
		expect(events[0].end).toEqual(new Date("2024-03-01"));
	});

	it("should rethrow non-Error network exceptions", async () => {
		fetchMock.mockRejectedValue("String network error");

		await expect(getEventsFromSite(2024)).rejects.toBe("String network error");
	});

	it("should extract title when extra markup (badges, icons) exists", async () => {
		const htmlWithBadge = `
      <table class="more_year">
        <tbody>
          <tr>
            <td>03 . 01</td>
            <td><a href="#">중간고사</a><span class="tag-new"></span></td>
          </tr>
          <tr>
            <td>03 . 02</td>
            <td><a href="#">개강일</a><i class="icon-important"></i><em></em></td>
          </tr>
        </tbody>
      </table>
    `;

		fetchMock.mockResolvedValue(new Response(htmlWithBadge));

		const events = await getEventsFromSite(2024);

		expect(events).toHaveLength(2);
		expect(events[0].title).toBe("중간고사");
		expect(events[1].title).toBe("개강일");
	});
});
