import { describe, expect, it, vi } from "vitest";
import { splitLongEvent } from "../../src/lib/transforms.js";
import {
  isDuplicate,
  normalizedLevenshtein,
  parseDateTime,
  getEventTimeRange,
  getInputTimeRange,
  timeRangesOverlap,
} from "../../src/lib/dedupe.js";

const existing = [
  {
    id: "1",
    summary: "Sample Event",
    description: "참가 신청 기간: 2025-10-02",
    start: { date: "2025-10-02" },
    end: { date: "2025-10-03" },
    extendedProperties: {
      private: {
        nttNo: "12345",
      },
    },
  },
];

describe("normalizedLevenshtein", () => {
  it("returns 1 for identical strings", () => {
    expect(normalizedLevenshtein("abc", "abc")).toBe(1);
  });

  it("returns value between 0 and 1", () => {
    const score = normalizedLevenshtein("abc", "def");
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });
});

describe("parseDateTime", () => {
  it("parses ISO 8601 datetime with timezone", () => {
    const date = parseDateTime("2025-10-22T09:00:00+09:00");
    expect(date).toBeInstanceOf(Date);
    expect(date.getUTCHours()).toBe(0); // 09:00 KST = 00:00 UTC
  });

  it("parses ISO 8601 datetime without timezone", () => {
    const date = parseDateTime("2025-10-22T09:00:00");
    expect(date).toBeInstanceOf(Date);
  });

  it("throws error for invalid datetime", () => {
    expect(() => parseDateTime("invalid-date")).toThrow();
  });
});

describe("getEventTimeRange", () => {
  it("returns null for all-day event", () => {
    const event = {
      id: "1",
      start: { date: "2025-10-22" },
      end: { date: "2025-10-23" },
    };
    const result = getEventTimeRange(event as any);
    expect(result).toBeNull();
  });

  it("returns time range for timed event", () => {
    const event = {
      id: "1",
      start: { dateTime: "2025-10-22T09:00:00+09:00" },
      end: { dateTime: "2025-10-22T10:00:00+09:00" },
    };
    const result = getEventTimeRange(event as any);
    expect(result).not.toBeNull();
    expect(result?.start).toBeInstanceOf(Date);
    expect(result?.end).toBeInstanceOf(Date);
  });

  it("returns null when missing dateTime property", () => {
    const event = {
      id: "1",
      start: {},
      end: {},
    };
    const result = getEventTimeRange(event as any);
    expect(result).toBeNull();
  });
});

describe("getInputTimeRange", () => {
  it("returns null for all-day event (no startTime)", () => {
    const input = {
      title: "All Day Event",
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
    };
    const result = getInputTimeRange(input as any, "2025-10-22");
    expect(result).toBeNull();
  });

  it("returns time range for timed event", () => {
    const input = {
      title: "Timed Event",
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "09:00",
      endTime: "10:00",
    };
    const result = getInputTimeRange(input as any, "2025-10-22");
    expect(result).not.toBeNull();
    expect(result?.start).toBeInstanceOf(Date);
    expect(result?.end).toBeInstanceOf(Date);
  });

  it("uses endTime 23:59 as default when missing", () => {
    const input = {
      title: "Event",
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "09:00",
    };
    const result = getInputTimeRange(input as any, "2025-10-22");
    expect(result?.end.getUTCHours()).toBe(14); // 23:59 KST = 14:59 UTC
  });
});

describe("timeRangesOverlap", () => {
  it("keeps a deadline distinct from an event in progress at that instant", () => {
    const instant = new Date("2026-04-20T10:00:00+09:00");
    const deadline = { start: instant, end: instant };
    const event = {
      start: new Date("2026-04-20T09:00:00+09:00"),
      end: new Date("2026-04-20T11:00:00+09:00"),
    };

    expect(timeRangesOverlap(deadline, event)).toBe(false);
    expect(timeRangesOverlap(event, deadline)).toBe(false);
  });

  it("returns true for complete overlap", () => {
    const range1 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T11:00:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T09:30:00+09:00"),
      end: new Date("2025-10-22T10:30:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(true);
  });

  it("returns true for partial overlap", () => {
    const range1 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T10:00:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T09:30:00+09:00"),
      end: new Date("2025-10-22T11:00:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(true);
  });

  it("returns false for adjacent ranges (no overlap)", () => {
    const range1 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T10:00:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T10:00:00+09:00"),
      end: new Date("2025-10-22T11:00:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(false);
  });

  it("returns false for sequential ranges (no overlap)", () => {
    const range1 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T10:00:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T14:00:00+09:00"),
      end: new Date("2025-10-22T15:00:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(false);
  });

  it("returns true for one-minute overlap at boundary", () => {
    const range1 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T10:01:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T10:00:00+09:00"),
      end: new Date("2025-10-22T11:00:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(true);
  });

  it("returns false for reverse ranges (one ends before other starts)", () => {
    const range1 = {
      start: new Date("2025-10-22T14:00:00+09:00"),
      end: new Date("2025-10-22T15:00:00+09:00"),
    };
    const range2 = {
      start: new Date("2025-10-22T09:00:00+09:00"),
      end: new Date("2025-10-22T10:00:00+09:00"),
    };
    expect(timeRangesOverlap(range1, range2)).toBe(false);
  });
});

describe("isDuplicate - split events", () => {
  // Trace: AC-1 — Older Calendar listings contain only the display titles.
  it.each([
    ["2027-02-10", "2027-02-14", "2027-02-11", "2027-02-15"],
    ["2026-12-15", "2027-12-20", "2026-12-16", "2027-12-21"],
  ])("recognizes distant markers across Korean New Year in either retry order (%s to %s)", async (
    startDate, endDate, startExclusive, endExclusive,
  ) => {
    const input = { title: "연수", description: "", startDate, endDate };
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-31T14:59:00Z"));
      const before = splitLongEvent(input);
      vi.setSystemTime(new Date("2026-12-31T15:15:00Z"));
      const after = splitLongEvent(input);
      for (const [saved, incoming] of [[before, after], [after, before]]) {
        const listed = saved.map((part, i) => ({
          id: String(i), summary: part.title, start: { date: part.startDate },
          end: { date: i === 0 ? startExclusive : endExclusive },
        }));
        expect(await Promise.all(incoming.map(part => isDuplicate(listed, part, { threshold: 0.85 }))))
          .toEqual([true, true]);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    [undefined, false],
    ["2026-12-20", false],
    ["2027-12-20", true],
  ] as const)("checks a lone marker against its stored endpoint (%s)", async (splitOtherDate, expected) => {
    const day = "2026-12-15";
    const listed = [{
      id: "1", summary: "연수 (~12-20)", start: { date: day },
      extendedProperties: { private: splitOtherDate ? { splitOtherDate } : {} },
    }];
    const candidate = {
      title: "연수 (~2027-12-20)", description: "", startDate: day, endDate: day, splitOtherDate: "2027-12-20",
    };
    expect(await isDuplicate(listed, candidate, { threshold: 0.85 })).toBe(expected);
  });

  it.each([
    ["2026-12-30", "연수 (~01-04)", "연수 (~2027-01-04)", true],
    ["2027-01-04", "연수 (12-30~)", "연수 (2026-12-30~)", true],
    ["2026-12-30", "연수 (~01-04)", "연수 (~2028-01-04)", false],
  ] as const)("anchors %s to its opposite endpoint %s vs %s", async (day, title, summary, expected) => {
    const listed = [{ id: "1", summary, start: { date: day }, description: "" }];
    const candidate = { title, description: "", startDate: day, endDate: day };
    expect(await isDuplicate(listed, candidate, { threshold: 0.85 })).toBe(expected);
  });
});

describe("isDuplicate", () => {
  it("matches by extended property", async () => {
    const candidate = {
      title: "Sample Event",
      description: "참가 신청 기간: 2025-10-02",
      startDate: "2025-10-02",
      endDate: "2025-10-02",
    };
    const result = await isDuplicate(existing as any, candidate, {
      threshold: 0.8,
      meta: { eventId: "", nttNo: "12345", processedAt: "", hash: "" },
    });
    expect(result).toBe(true);
  });

  it("does not match events without nttNo meta", async () => {
    // Use different event to avoid high similarity match
    const existingEvents = [
      {
        id: "1",
        summary: "Different Event",
        description: "Different description",
        start: { date: "2025-10-02" },
        end: { date: "2025-10-03" },
        extendedProperties: {
          private: {
            nttNo: "99999",
          },
        },
      },
    ];
    const candidate = {
      title: "Sample Event",
      description: "참가 신청 기간: 2025-10-02",
      startDate: "2025-10-02",
      endDate: "2025-10-02",
    };
    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.8,
    });
    expect(result).toBe(false);
  });
});

describe("isDuplicate - related links", () => {
  const links = "관련 링크:\n- https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28&nttNo=";
  const matches = (listed: string | undefined, description: string) => isDuplicate(
    [{ id: "1", summary: "수학 특강", description: listed, start: { date: "2025-10-02" } }],
    { title: "봄 강연회", description, startDate: "2025-10-02", endDate: "2025-10-02" },
    { threshold: 0.85 },
  );

  it.each([
    ["different summaries", `수학 특강\n\n${links}84558`, `과학 특강\n\n${links}84559`, false],
    ["the same summary", `수학 특강\n\n${links}84558`, `수학 특강\n\n${links}84559`, true],
    ["only links and no listed description", undefined, `\n\n${links}84559`, false],
    ["a highlight about links", `안내\n\n- 관련 링크: 수학과\n\n${links}84558`, `안내\n\n- 관련 링크: 도서관 누리집\n\n${links}84559`, false],
  ])("compares descriptions with %s", async (_label, listed, description, expected) => {
    expect(await matches(listed, description)).toBe(expected);
  });
});

describe("isDuplicate - Time-based scenarios", () => {
  it("matches a KST deadline listed on the previous UTC date", async () => {
    const deadline = { dateTime: "2027-01-06T23:30:00Z" };
    const result = await isDuplicate(
      [{ id: "1", summary: "Deadline", start: deadline, end: deadline }],
      {
        title: "Deadline", description: "",
        startDate: "2027-01-07", endDate: "2027-01-07",
        startTime: "08:30", endTime: "08:30",
      },
      { threshold: 0.85 },
    );
    expect(result).toBe(true);
  });

  it("keeps overlapping events with different KST start dates separate", async () => {
    const result = await isDuplicate(
      [{
        id: "1", summary: "Workshop",
        start: { dateTime: "2027-01-06T15:00:00Z" },
        end: { dateTime: "2027-01-06T16:00:00Z" },
      }],
      {
        title: "Workshop", description: "",
        startDate: "2027-01-06", endDate: "2027-01-07",
        startTime: "23:30", endTime: "00:30",
      },
      { threshold: 0.85 },
    );
    expect(result).toBe(false);
  });

  it("does not match same-day events with non-overlapping times", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "Morning Event",
        description: "학술제",
        start: { dateTime: "2025-10-22T09:00:00+09:00" },
        end: { dateTime: "2025-10-22T10:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "Afternoon Event",
      description: "가요제",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "14:00",
      endTime: "15:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(false);
  });

  it("matches same-day events with overlapping times and high similarity", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "Conference Day",
        description: "학술회의",
        start: { dateTime: "2025-10-22T09:00:00+09:00" },
        end: { dateTime: "2025-10-22T11:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "Conference Day",
      description: "학술회의",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "10:00",
      endTime: "12:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(true);
  });

  it("matches an equal event that ends when it starts", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "연수 (~04-24)",
        description: "교원 연수",
        start: { dateTime: "2026-04-20T14:00:00+09:00" },
        end: { dateTime: "2026-04-20T14:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "연수 (~04-24)",
      description: "교원 연수",
      startDate: "2026-04-20",
      endDate: "2026-04-20",
      startTime: "14:00",
      endTime: "14:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(true);
  });

  it("does not match an event with a duration that starts with an event without one", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "교원 연수",
        description: "오전 안내",
        start: { dateTime: "2026-04-20T14:00:00+09:00" },
        end: { dateTime: "2026-04-20T14:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "교원 연수",
      description: "다른 연수",
      startDate: "2026-04-20",
      endDate: "2026-04-20",
      startTime: "14:00",
      endTime: "16:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(false);
  });

  it("does not match timed event with all-day event", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "All Day Event",
        description: "공휴일",
        start: { date: "2025-10-22" },
        end: { date: "2025-10-23" },
      },
    ];

    const candidate = {
      title: "All Day Event",
      description: "공휴일",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "09:00",
      endTime: "10:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(false);
  });

  it("matches all-day events on same day with high title similarity", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "School Foundation Day",
        description: "",
        start: { date: "2025-10-22" },
        end: { date: "2025-10-23" },
      },
    ];

    const candidate = {
      title: "School Foundation Day",
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(true);
  });

  it("does not match events at exact boundary time (10:00 → 10:00)", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "Morning Session",
        description: "",
        start: { dateTime: "2025-10-22T09:00:00+09:00" },
        end: { dateTime: "2025-10-22T10:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "Afternoon Session",
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "10:00",
      endTime: "11:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(false);
  });

  it("matches low-similarity titles only if time overlaps", async () => {
    const existingEvents = [
      {
        id: "1",
        summary: "Morning Meeting",
        description: "",
        start: { dateTime: "2025-10-22T09:00:00+09:00" },
        end: { dateTime: "2025-10-22T10:00:00+09:00" },
      },
    ];

    const candidate = {
      title: "Afternoon Gathering", // Different title
      description: "",
      startDate: "2025-10-22",
      endDate: "2025-10-22",
      startTime: "14:00",
      endTime: "15:00",
    };

    const result = await isDuplicate(existingEvents as any, candidate, {
      threshold: 0.85,
    });
    expect(result).toBe(false); // No time overlap, should not match
  });
});
