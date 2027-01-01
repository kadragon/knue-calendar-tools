import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";
import {
	createMockExecutionContext,
	createMockRequest,
	installMockCaches,
	MockKVNamespace,
	mockHtmlResponse,
} from "./helpers/mocks";

vi.mock("../src/utils/academic-year", () => ({
	getAcademicYearsToFetch: () => [2024, 2023],
}));

/** Every warning, unfiltered and without its timestamp. */
const warnings = () =>
	vi.mocked(console.warn).mock.calls.map(([line]) => {
		const { timestamp: _, ...entry } = JSON.parse(line);
		return entry;
	});

// The parser is real here: only the site request is stubbed.
describe.each([
	[
		2024,
		"an annual table with only invalid start dates",
		200,
		'<table class="more_year"><tr><td>04 . 31</td><td>Exam</td></tr></table>',
	],
	[2024, "an HTTP error", 500],
	[2023, "an HTTP error", 500],
	[2024, "a page without the calendar", 200],
	[2023, "a page without the calendar", 200],
])("year %i returns %s", (failed, _answer, status, body = "down") => {
	let kv: MockKVNamespace;
	let env: Env;
	let cacheRestore: { restore(): void };

	beforeEach(() => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		kv = new MockKVNamespace();
		env = { KNUE_CAL_KV: kv as unknown as KVNamespace };
		cacheRestore = installMockCaches();
		vi.stubGlobal("fetch", async (url: string) =>
			url.includes(`searchY=${failed}`)
				? new Response(body, { status })
				: new Response(mockHtmlResponse),
		);
	});

	afterEach(() => {
		cacheRestore.restore();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	const requestCalendar = () =>
		worker.fetch(createMockRequest(), env, createMockExecutionContext());

	it("serves the stored calendar and does not overwrite it", async () => {
		const stored = "BEGIN:VCALENDAR\ncomplete\nEND:VCALENDAR";
		await kv.put("latest", stored, {
			metadata: {
				updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
				etag: '"complete"',
			},
		});

		const response = await requestCalendar();

		expect(response.status).toBe(200);
		expect(await response.text()).toBe(stored);
		expect(response.headers.get("cache-control")).toBe("public, max-age=60");
		expect(await kv.get("latest")).toBe(stored);
		expect(warnings()).toEqual([
			{
				level: "warn",
				message: "ICS generation failed, serving stale cache as fallback",
			},
		]);
	});

	it("returns 503 and stores nothing when no calendar is stored", async () => {
		const response = await requestCalendar();

		expect(response.status).toBe(503);
		expect(await kv.get("latest")).toBeNull();
		expect(warnings()).toEqual([]);
	});
});

it.each([
	["only the range", "", ["20231223", "20240302"]],
	["a separate one-day row", "12 . 23", ["20231223", "20231223", "20240302"]],
	[
		"an unconfirmed end",
		"12 . 23 - 03 . 05",
		["20231223", "20231223", "20240302"],
	],
] as const)(
	"reconciles a winter range with the March view and %s",
	async (_, extra, expected) => {
		const row = "<tr><td>12 . 23 - 03 . 02</td><td>Winter</td></tr>";
		const additional = extra ? `<tr><td>${extra}</td><td>Winter</td></tr>` : "";
		const annual = `<table class="more_year">${row}${additional}</table>`;
		const march = `<table class="more_month">${row}</table><table class="more_year"></table>`;
		const kv = new MockKVNamespace();
		const cache = installMockCaches();
		vi.stubGlobal(
			"fetch",
			async (url: string) =>
				new Response(url.includes("searchY=2023") ? annual : march),
		);
		try {
			const response = await worker.fetch(
				createMockRequest(),
				{ KNUE_CAL_KV: kv as unknown as KVNamespace },
				createMockExecutionContext(),
			);
			const ics = await response.text();
			expect(ics.match(/DTSTART;VALUE=DATE:\d+/g)).toEqual(
				expected.map((date) => `DTSTART;VALUE=DATE:${date}`),
			);
			expect(ics).toContain("SUMMARY:Winter 시작");
			expect(ics).toContain("SUMMARY:Winter 종료");
			expect(await kv.get("latest")).toBe(ics);
		} finally {
			cache.restore();
			vi.unstubAllGlobals();
		}
	},
);

it.each([
	"04 . 31",
	"04 . 31 - 미정",
	"04 . 31 - 05 . 32",
	"미정",
	"미정 - 04 . 10",
])(
	"warns once without raw input for the unreadable start in %s",
	async (date) => {
		vi.spyOn(console, "warn").mockImplementation(() => {});
		const invalid = `<tr><td>${date}</td><td>Lost</td></tr>`;
		const annual = `
		<table class="more_month">${invalid}</table>
		<table class="more_year">
			<tr><td>04 . 06</td><td>First</td></tr>
			${invalid}
			<tr><td>02 . 30</td><td>추석</td></tr>
			<tr><td>02 . 30</td><td>수업보강</td></tr>
			<tr><td>04 . 08</td><td>Second</td></tr>
		</table>`;
		const unpublished = '<table class="more_year"></table>';
		const kv = new MockKVNamespace();
		const cache = installMockCaches();
		vi.stubGlobal(
			"fetch",
			async (url: string) =>
				new Response(url.includes("searchY=2024") ? annual : unpublished),
		);
		try {
			const response = await worker.fetch(
				createMockRequest(),
				{ KNUE_CAL_KV: kv as unknown as KVNamespace },
				createMockExecutionContext(),
			);
			const ics = await response.text();

			expect(ics.match(/SUMMARY:.+/g)?.map((line) => line.trim())).toEqual([
				"SUMMARY:First",
				"SUMMARY:Second",
			]);
			expect(warnings()).toEqual([
				{
					level: "warn",
					message: "시작일 오류 1건",
					data: { academicYear: 2024, code: "INVALID_START_DATE", count: 1 },
				},
			]);
		} finally {
			cache.restore();
			vi.unstubAllGlobals();
			vi.restoreAllMocks();
		}
	},
);
