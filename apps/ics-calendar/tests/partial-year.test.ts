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
	});

	it("returns 503 and stores nothing when no calendar is stored", async () => {
		const response = await requestCalendar();

		expect(response.status).toBe(503);
		expect(await kv.get("latest")).toBeNull();
	});
});
