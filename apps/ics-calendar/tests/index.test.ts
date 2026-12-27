import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "../src/index";
import type { Env } from "../src/types";
import {
	createMockExecutionContext,
	createMockRequest,
	installMockCaches,
	MockKVNamespace,
} from "./helpers/mocks";

// Mock the parser module
vi.mock("../src/parser", () => ({
	getEventsFromSite: vi.fn().mockResolvedValue([
		{
			start: new Date("2024-03-01"),
			end: new Date("2024-03-01"),
			title: "개강일",
		},
		{
			start: new Date("2024-06-01"),
			end: new Date("2024-08-31"),
			title: "여름방학",
		},
	]),
}));

// Mock the academic-year module to return predictable values
vi.mock("../src/utils/academic-year", () => ({
	getAcademicYearsToFetch: vi.fn().mockReturnValue([2024, 2023]),
}));

describe("Main Worker Handler", () => {
	let kvStore: MockKVNamespace;
	let env: Env;
	let ctx: ExecutionContext;
	let cacheRestore: { restore(): void };

	beforeEach(() => {
		kvStore = new MockKVNamespace();
		env = { KNUE_CAL_KV: kvStore as unknown as KVNamespace };
		ctx = createMockExecutionContext();
		cacheRestore = installMockCaches();
		vi.clearAllMocks();
	});

	afterEach(() => {
		cacheRestore.restore();
	});

	describe("fetch handler", () => {
		it("should generate ICS on-demand when not in KV", async () => {
			const request = createMockRequest("https://example.com/calendar.ics");

			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(200);
			expect(response.headers.get("content-type")).toBe(
				"text/calendar; charset=utf-8",
			);
			const ics = await response.text();
			expect(ics).toContain("BEGIN:VCALENDAR");
			expect(ics).toContain("개강일");
		});

		it("should fetch two academic years and call getEventsFromSite twice", async () => {
			const { getEventsFromSite } = await import("../src/parser.js");

			const request = createMockRequest("https://example.com/calendar.ics");
			await worker.fetch(request, env, ctx);

			expect(getEventsFromSite).toHaveBeenCalledTimes(2);
			expect(getEventsFromSite).toHaveBeenCalledWith(2024);
			expect(getEventsFromSite).toHaveBeenCalledWith(2023);
		});

		it("should return ICS file when available", async () => {
			const icsContent = "BEGIN:VCALENDAR\nEND:VCALENDAR";
			const now = new Date();
			const metadata = {
				updatedAt: now.toISOString(),
				etag: "test-etag",
			};
			await kvStore.put("latest", icsContent, { metadata });

			const request = createMockRequest("https://example.com/calendar.ics");
			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe(icsContent);
			expect(response.headers.get("content-type")).toBe(
				"text/calendar; charset=utf-8",
			);
			expect(response.headers.get("etag")).toBeTruthy();
		});

		it("should return 304 for matching ETag", async () => {
			const icsContent = "BEGIN:VCALENDAR\nEND:VCALENDAR";
			await kvStore.put("latest", icsContent);

			// First request to get ETag
			const firstRequest = createMockRequest(
				"https://example.com/calendar.ics",
			);
			const firstResponse = await worker.fetch(firstRequest, env, ctx);
			const etag = firstResponse.headers.get("etag");
			expect(etag).toBeTruthy();

			// Second request with If-None-Match
			const secondRequest = createMockRequest(
				"https://example.com/calendar.ics",
				{
					"if-none-match": etag ?? "",
				},
			);
			const secondResponse = await worker.fetch(secondRequest, env, ctx);

			expect(secondResponse.status).toBe(304);
		});

		it.each(["KV", "HTTP cache"])(
			"should send the validators and cache lifetime of the 200 in a 304 from %s",
			async (source) => {
				const updatedAt = new Date();
				await kvStore.put("latest", "BEGIN:VCALENDAR\nEND:VCALENDAR", {
					metadata: { updatedAt: updatedAt.toISOString(), etag: "test-etag" },
				});
				const url = "https://example.com/calendar.ics";
				if (source === "HTTP cache") {
					const warm = await worker.fetch(createMockRequest(url), env, ctx);
					expect(warm.headers.get("cache-control")).toBe(
						"public, max-age=86400",
					);
					kvStore.clear();
				}

				const response = await worker.fetch(
					createMockRequest(url, { "if-none-match": "test-etag" }),
					env,
					ctx,
				);

				expect(response.status).toBe(304);
				expect(Object.fromEntries(response.headers)).toEqual({
					"cache-control": "public, max-age=86400",
					etag: "test-etag",
					"last-modified": updatedAt.toUTCString(),
				});
			},
		);

		it("should serve ICS without compression", async () => {
			const icsContent = "BEGIN:VCALENDAR\nEND:VCALENDAR";
			await kvStore.put("latest", icsContent);

			const request = createMockRequest("https://example.com/calendar.ics", {
				"accept-encoding": "gzip, deflate",
			});

			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(200);
			expect(response.headers.get("content-encoding")).toBeNull();
			expect(response.headers.get("content-type")).toBe(
				"text/calendar; charset=utf-8",
			);
		});

		it("should return 404 for non-ICS paths", async () => {
			const request = createMockRequest("https://example.com/other-path");

			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(404);
			expect(await response.text()).toBe("Not found");
		});

		it.each([
			{ reason: new Error("KV Error"), message: "KV Error" },
			{ reason: "String error", message: "String error" },
		])("handles a rejected KV read ($message)", async ({ reason, message }) => {
			vi.spyOn(kvStore, "getWithMetadata").mockRejectedValue(reason);
			const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
			try {
				const request = createMockRequest("https://example.com/calendar.ics");
				const response = await worker.fetch(request, env, ctx);

				expect(response.status).toBe(500);
				expect(await response.text()).toBe("Internal server error");
				expect(JSON.parse(errorLog.mock.calls[0][0]).data.error).toBe(message);
			} finally {
				errorLog.mockRestore();
			}
		});
	});

	describe("on-demand cache behavior", () => {
		it("should serve cached ICS when within 24 hours", async () => {
			const icsContent = "BEGIN:VCALENDAR\n개강일\nEND:VCALENDAR";
			const now = new Date();
			const metadata = {
				updatedAt: now.toISOString(),
				etag: "test-etag-123",
			};

			await kvStore.put("latest", icsContent, { metadata });

			const request = createMockRequest("https://example.com/calendar.ics");
			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(200);
			expect(await response.text()).toBe(icsContent);
			expect(response.headers.get("etag")).toBe("test-etag-123");
		});

		it("regenerates a calendar with a future KV timestamp", async () => {
			await kvStore.put("latest", "old", {
				metadata: { updatedAt: new Date(Date.now() + 600_000).toISOString() },
			});

			const response = await worker.fetch(createMockRequest(), env, ctx);

			expect(await response.text()).toContain("개강일");
		});

		it("should regenerate ICS when cache is older than 24 hours", async () => {
			const oldIcs = "BEGIN:VCALENDAR\n이전\nEND:VCALENDAR";
			const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000); // 25 hours ago

			const metadata = {
				updatedAt: oldDate.toISOString(),
				etag: "old-etag",
			};

			await kvStore.put("latest", oldIcs, { metadata });

			const request = createMockRequest("https://example.com/calendar.ics");
			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(200);
			const ics = await response.text();
			expect(ics).toContain("BEGIN:VCALENDAR");
			expect(ics).toContain("개강일"); // New events, not old ones
		});

		it.each([undefined, "invalid", "2099-01-01T00:00:00Z"])(
			"omits untrusted Last-Modified on fallback (updatedAt: %s)",
			async (updatedAt) => {
				await kvStore.put("latest", "old", { metadata: { updatedAt } });
				const { getEventsFromSite } = await import("../src/parser.js");
				vi.mocked(getEventsFromSite).mockRejectedValueOnce(
					new Error("offline"),
				);

				const response = await worker.fetch(createMockRequest(), env, ctx);

				expect(await response.text()).toBe("old");
				expect(response.headers.get("last-modified")).toBeNull();
				expect(response.headers.get("cache-control")).toBe(
					"public, max-age=60",
				);
			},
		);

		it("should use stale cache as fallback when generation fails", async () => {
			const staleIcs = "BEGIN:VCALENDAR\nstale\nEND:VCALENDAR";
			const oldDate = new Date(Date.now() - 25 * 60 * 60 * 1000);

			const metadata = {
				updatedAt: oldDate.toISOString(),
				etag: "stale-etag",
			};

			await kvStore.put("latest", staleIcs, { metadata });

			// Mock parser to fail
			const { getEventsFromSite } = await import("../src/parser.js");
			vi.mocked(getEventsFromSite).mockRejectedValueOnce(
				new Error("Parser error"),
			);

			const request = createMockRequest("https://example.com/calendar.ics");
			const response = await worker.fetch(request, env, ctx);

			// Should serve stale cache instead of failing
			expect(response.status).toBe(200);
			expect(await response.text()).toBe(staleIcs);
			expect(response.headers.get("etag")).toBe("stale-etag");
			expect(response.headers.get("last-modified")).toBe(oldDate.toUTCString());
			expect(response.headers.get("cache-control")).toBe("public, max-age=60");
		});

		it("should send the short cache lifetime in a 304 for a stale calendar", async () => {
			await kvStore.put("latest", "BEGIN:VCALENDAR\nEND:VCALENDAR", {
				metadata: {
					updatedAt: new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString(),
					etag: "stale-etag",
				},
			});
			const { getEventsFromSite } = await import("../src/parser.js");
			vi.mocked(getEventsFromSite).mockRejectedValueOnce(
				new Error("Parser error"),
			);

			const response = await worker.fetch(
				createMockRequest("https://example.com/calendar.ics", {
					"if-none-match": "stale-etag",
				}),
				env,
				ctx,
			);

			expect(response.status).toBe(304);
			expect(response.headers.get("cache-control")).toBe("public, max-age=60");
		});

		it.each(["empty", "expired"])(
			"should serve the generated calendar when storing it over an %s KV fails",
			async (state) => {
				if (state === "expired") {
					await kvStore.put("latest", "BEGIN:VCALENDAR\nstale\nEND:VCALENDAR", {
						metadata: {
							updatedAt: new Date(
								Date.now() - 25 * 60 * 60 * 1000,
							).toISOString(),
							etag: "stale-etag",
						},
					});
				}
				vi.spyOn(kvStore, "put").mockRejectedValue(new Error("KV put failed"));
				const errorLog = vi
					.spyOn(console, "error")
					.mockImplementation(() => {});

				const response = await worker.fetch(
					createMockRequest("https://example.com/calendar.ics"),
					env,
					ctx,
				);

				expect(response.status).toBe(200);
				expect(await response.text()).toContain("개강일");
				expect(response.headers.get("cache-control")).toBe(
					"public, max-age=86400",
				);
				expect(JSON.stringify(errorLog.mock.calls)).toContain("KV put failed");
				errorLog.mockRestore();
			},
		);

		it("should keep the ETag when unchanged events are regenerated later", async () => {
			vi.useFakeTimers({ toFake: ["Date"] });
			try {
				const generateAt = async (time: string) => {
					vi.setSystemTime(new Date(time));
					kvStore.clear();
					cacheRestore.restore();
					cacheRestore = installMockCaches();
					return worker.fetch(createMockRequest(), env, ctx);
				};

				const first = await generateAt("2024-04-01T03:00:00Z");
				const second = await generateAt("2024-04-02T04:05:06Z");

				expect(second.headers.get("etag")).toBe(first.headers.get("etag"));
				expect(await second.text()).toBe(await first.text());
			} finally {
				vi.useRealTimers();
			}
		});

		it("should serve the calendar when writing the HTTP cache fails", async () => {
			vi.spyOn(caches.default, "put").mockRejectedValue(
				new Error("cache put failed"),
			);
			const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

			const response = await worker.fetch(createMockRequest(), env, ctx);

			expect(response.status).toBe(200);
			expect(await response.text()).toContain("개강일");
			expect(JSON.stringify(errorLog.mock.calls)).toContain("cache put failed");
			errorLog.mockRestore();
		});

		it("should serve the calendar when reading the HTTP cache fails", async () => {
			vi.spyOn(caches.default, "match").mockRejectedValue(
				new Error("cache match failed"),
			);
			const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});

			const response = await worker.fetch(createMockRequest(), env, ctx);

			expect(response.status).toBe(200);
			expect(await response.text()).toContain("개강일");
			expect(JSON.stringify(errorLog.mock.calls)).toContain(
				"cache match failed",
			);
			errorLog.mockRestore();
		});

		it("should return 503 when no cache and generation fails", async () => {
			// Mock parser to fail
			const { getEventsFromSite } = await import("../src/parser.js");
			vi.mocked(getEventsFromSite).mockRejectedValueOnce(
				new Error("Parser error"),
			);

			const request = createMockRequest("https://example.com/calendar.ics");
			const response = await worker.fetch(request, env, ctx);

			expect(response.status).toBe(503);
			expect(await response.text()).toBe("Calendar not available yet");
		});
	});
});
