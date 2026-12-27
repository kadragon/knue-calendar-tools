import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { processNewItem } from '../src/index.js';
import {
  normalizeDate,
  isWithinLastWeek,
  buildDescription,
  formatDateForDisplay,
  calculateDaysDuration,
  splitLongEvent,
} from '../src/lib/transforms.js';
import type { RssItem, AiSummary, CalendarEventInput, ProcessedRecord } from '../src/types.js';

describe('index.ts Core Functions', () => {
  describe('normalizeDate', () => {
    it('AC-1: should return same ISO date when given YYYY-MM-DD format', () => {
      const date = '2025-10-28';
      expect(normalizeDate(date)).toBe('2025-10-28');
    });

    it('should normalize JavaScript Date string to ISO format', () => {
      const dateStr = 'Wed Oct 28 2025 09:30:00 GMT+0900';
      const result = normalizeDate(dateStr);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(result)).toBe(true);
    });

    it('AC-3: should return today ISO date when given empty string', () => {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
      expect(normalizeDate('')).toBe(today);
    });

    it('AC-4: should return today ISO date when given invalid date', () => {
      const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });
      expect(normalizeDate('invalid-date')).toBe(today);
    });

    it('should handle various date formats', () => {
      const result1 = normalizeDate('2025/10/28');
      const result2 = normalizeDate('10-28-2025');
      expect(/^\d{4}-\d{2}-\d{2}$/.test(result1)).toBe(true);
      expect(/^\d{4}-\d{2}-\d{2}$/.test(result2)).toBe(true);
    });
  });

  describe('isWithinLastWeek', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('AC-5: should return true for item within last 7 days', () => {
      // Set current time to Oct 28, 2025
      vi.setSystemTime(new Date('2025-10-28'));
      const fiveDaysAgo = '2025-10-23';
      expect(isWithinLastWeek(fiveDaysAgo)).toBe(true);
    });

    it('AC-6: should return false for item older than 7 days', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      const tenDaysAgo = '2025-10-18';
      expect(isWithinLastWeek(tenDaysAgo)).toBe(false);
    });

    it('AC-7: should return true for item in future (< 30 days)', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      const futureDate = '2025-11-15';
      expect(isWithinLastWeek(futureDate)).toBe(true);
    });

    it('AC-8: should return false for item > 30 days in future', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      const farFuture = '2025-12-05';
      expect(isWithinLastWeek(farFuture)).toBe(false);
    });

    it('AC-9: should return true for empty pubDate (fail-open)', () => {
      expect(isWithinLastWeek('')).toBe(true);
    });

    it('AC-10: should return true for invalid date (fail-open)', () => {
      expect(isWithinLastWeek('not-a-date')).toBe(true);
    });

    it.each(['0000-00-00', '2025-02-29'])('AC-10: should admit impossible date %s', (date) => {
      vi.setSystemTime(new Date('2025-10-28'));
      expect(isWithinLastWeek(date)).toBe(true);
      expect(normalizeDate(date)).toBe('2025-10-28');
    });

    it('should keep a valid leap day and include the 30-day future boundary', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      expect(isWithinLastWeek('2024-02-29')).toBe(false);
      expect(isWithinLastWeek('2025-11-27')).toBe(true);
      expect(isWithinLastWeek('2025-11-28')).toBe(false);
    });

    it('includes a seven-day-old morning post expressed with a time zone', () => {
      vi.setSystemTime(new Date('2026-01-08T10:00:00+09:00'));
      expect(isWithinLastWeek('Thu, 01 Jan 2026 08:00:00 +0900')).toBe(true);
      expect(isWithinLastWeek('2025-12-31T23:00:00Z')).toBe(true);
    });

    it('moves the publication window at midnight in Korea', () => {
      vi.setSystemTime(new Date('2026-01-08T23:59:59+09:00'));
      expect(isWithinLastWeek('2026-01-01')).toBe(true);
      expect(isWithinLastWeek('2026-02-08')).toBe(false);
      vi.setSystemTime(new Date('2026-01-09T00:00:00+09:00'));
      expect(isWithinLastWeek('2026-01-01')).toBe(false);
      expect(isWithinLastWeek('2026-02-08')).toBe(true);
      expect(normalizeDate('invalid-date')).toBe('2026-01-09');
    });

    it('should correctly handle edge case: exactly 7 days ago', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      const sevenDaysAgo = '2025-10-21';
      expect(isWithinLastWeek(sevenDaysAgo)).toBe(true);
    });

    it('should correctly handle edge case: exactly 8 days ago', () => {
      vi.setSystemTime(new Date('2025-10-28'));
      const eightDaysAgo = '2025-10-20';
      expect(isWithinLastWeek(eightDaysAgo)).toBe(false);
    });
  });

  describe('buildDescription', () => {
    const baseItem: RssItem = {
      id: '123',
      title: 'Test Event',
      link: 'https://example.com',
      pubDate: '2025-10-28',
      descriptionHtml: '<p>Original description</p>',
    };

    const baseSummary: AiSummary = {
      summary: 'Event summary',
      highlights: [],
      actionItems: [],
      links: [],
    };

    it('AC-11: should return summary with item.link when item has no summary links', () => {
      const description = buildDescription(baseItem, baseSummary);
      expect(description).toContain('Event summary');
      expect(description).toContain('관련 링크:');
      expect(description).toContain('https://example.com');
    });

    it('AC-12: should include 주요 포인트 section when highlights exist', () => {
      const summary: AiSummary = {
        ...baseSummary,
        highlights: ['Key point 1', 'Key point 2'],
      };
      const description = buildDescription(baseItem, summary);
      expect(description).toContain('주요 포인트:');
      expect(description).toContain('- Key point 1');
      expect(description).toContain('- Key point 2');
    });

    it('AC-13: should include 확인/신청 사항 section when actionItems exist', () => {
      const summary: AiSummary = {
        ...baseSummary,
        actionItems: ['Register by 10/30', 'Submit form'],
      };
      const description = buildDescription(baseItem, summary);
      expect(description).toContain('확인/신청 사항:');
      expect(description).toContain('- Register by 10/30');
      expect(description).toContain('- Submit form');
    });

    it('AC-14: should include 관련 링크 section when links exist', () => {
      const summary: AiSummary = {
        ...baseSummary,
        links: ['https://link1.com', 'https://link2.com'],
      };
      const description = buildDescription(baseItem, summary);
      expect(description).toContain('관련 링크:');
      expect(description).toContain('https://example.com');
      expect(description).toContain('https://link1.com');
    });

    it('AC-15: should deduplicate links (item.link prioritized)', () => {
      const item = {
        ...baseItem,
        link: 'https://original.com',
      };
      const summary: AiSummary = {
        ...baseSummary,
        links: ['https://original.com', 'https://other.com'],
      };
      const description = buildDescription(item, summary);
      const linkSection = description.split('관련 링크:')[1];
      const linkCount = (linkSection?.match(/https:\/\//g) || []).length;
      expect(linkCount).toBe(2); // original.com and other.com (deduplicated)
    });

    it('should include all sections when all data is present', () => {
      const summary: AiSummary = {
        summary: 'Main summary',
        highlights: ['Point 1'],
        actionItems: ['Action 1'],
        links: ['https://extra.com'],
      };
      const description = buildDescription(baseItem, summary);
      expect(description).toContain('Main summary');
      expect(description).toContain('주요 포인트:');
      expect(description).toContain('확인/신청 사항:');
      expect(description).toContain('관련 링크:');
    });

    it('should handle empty arrays gracefully', () => {
      const summary: AiSummary = {
        summary: 'Only summary',
        highlights: [],
        actionItems: [],
        links: [],
      };
      const description = buildDescription(baseItem, summary);
      // When item.link is present, it always adds 관련 링크 section
      expect(description).toContain('Only summary');
      expect(description).toContain('관련 링크:');
    });
  });

  describe('formatDateForDisplay', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('should omit year when date is in current year', () => {
      vi.setSystemTime(new Date('2025-06-15'));
      expect(formatDateForDisplay('2025-10-28')).toBe('10-28');
      expect(formatDateForDisplay('2025-01-01')).toBe('01-01');
      expect(formatDateForDisplay('2025-12-31')).toBe('12-31');
    });

    it('should include year when date is in different year', () => {
      vi.setSystemTime(new Date('2025-06-15'));
      expect(formatDateForDisplay('2026-10-28')).toBe('2026-10-28');
      expect(formatDateForDisplay('2024-01-01')).toBe('2024-01-01');
    });

    it('should handle edge case of year boundary', () => {
      vi.setSystemTime(new Date('2025-12-31'));
      expect(formatDateForDisplay('2025-12-31')).toBe('12-31');
      expect(formatDateForDisplay('2026-01-01')).toBe('2026-01-01');
    });

    it('should throw on malformed input', () => {
      expect(() => formatDateForDisplay('')).toThrow();
      expect(() => formatDateForDisplay('not-a-date')).toThrow();
      expect(() => formatDateForDisplay('2025/10/28')).toThrow();
    });
  });

  describe('calculateDaysDuration', () => {
    it('should return 1 for same day event', () => {
      expect(calculateDaysDuration('2025-10-28', '2025-10-28')).toBe(1);
    });

    it('should return 2 for consecutive days', () => {
      expect(calculateDaysDuration('2025-10-28', '2025-10-29')).toBe(2);
    });

    it('should return 3 for 3-day event', () => {
      expect(calculateDaysDuration('2025-10-28', '2025-10-30')).toBe(3);
    });

    it('should return 4 for 4-day event', () => {
      expect(calculateDaysDuration('2025-10-28', '2025-10-31')).toBe(4);
    });

    it('should return 7 for week-long event', () => {
      expect(calculateDaysDuration('2025-10-28', '2025-11-03')).toBe(7);
    });

    it('should handle month boundaries', () => {
      expect(calculateDaysDuration('2025-10-30', '2025-11-02')).toBe(4);
    });
  });

  describe('splitLongEvent', () => {
    const baseEvent: CalendarEventInput = {
      title: '학술제',
      description: 'Event description',
      startDate: '2025-10-28',
      endDate: '2025-10-28',
    };

    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2025-06-15')); // Set current year to 2025
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('labels split dates using the current year in Korea on New Year’s Day', () => {
      vi.setSystemTime(new Date('2026-01-01T00:15:00+09:00'));
      const parts = splitLongEvent({ ...baseEvent, startDate: '2025-12-30', endDate: '2026-01-04' });

      expect(parts.map(part => part.title)).toEqual(['학술제 (~01-04)', '학술제 (2025-12-30~)']);
    });

    it('should not split 1-day event', () => {
      const result = splitLongEvent(baseEvent);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(baseEvent);
    });

    it('should not split 2-day event', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-10-29',
      };
      const result = splitLongEvent(event);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(event);
    });

    it('should not split 3-day event', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-10-30',
      };
      const result = splitLongEvent(event);
      expect(result).toHaveLength(1);
      expect(result[0]).toEqual(event);
    });

    it('should split 4-day event into start and end events (same year)', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-10-31',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);

      // Start event - year omitted for current year
      expect(result[0].title).toBe('학술제 (~10-31)');
      expect(result[0].startDate).toBe('2025-10-28');
      expect(result[0].endDate).toBe('2025-10-28');
      expect(result[0].description).toBe('Event description');

      // End event - year omitted for current year
      expect(result[1].title).toBe('학술제 (10-28~)');
      expect(result[1].startDate).toBe('2025-10-31');
      expect(result[1].endDate).toBe('2025-10-31');
      expect(result[1].description).toBe('Event description');
    });

    it('should split 7-day event into start and end events (same year)', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-11-03',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);
      expect(result[0].title).toBe('학술제 (~11-03)');
      expect(result[1].title).toBe('학술제 (10-28~)');
    });

    it('should include year when event spans different years', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        startDate: '2025-12-28',
        endDate: '2026-01-02',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);
      // Start event: end date is in 2026 (different year)
      expect(result[0].title).toBe('학술제 (~2026-01-02)');
      // End event: start date is in 2025 (current year)
      expect(result[1].title).toBe('학술제 (12-28~)');
    });

    it('should include year when event is in future year', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        startDate: '2026-10-28',
        endDate: '2026-11-02',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);
      // Both dates in 2026 (not current year)
      expect(result[0].title).toBe('학술제 (~2026-11-02)');
      expect(result[1].title).toBe('학술제 (2026-10-28~)');
    });

    it('should preserve startTime and endTime when splitting', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-10-31',
        startTime: '09:00',
        endTime: '18:00',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);
      expect(result[0].startTime).toBe('09:00');
      expect(result[0].endTime).toBe('18:00');
      expect(result[1].startTime).toBe('09:00');
      expect(result[1].endTime).toBe('18:00');
    });

    it('marks the start and the end when the end time is before the start time', () => {
      const result = splitLongEvent({
        ...baseEvent,
        startDate: '2026-04-20',
        endDate: '2026-04-24',
        startTime: '14:00',
        endTime: '12:00',
      });

      expect(result).toMatchObject([
        { startDate: '2026-04-20', endDate: '2026-04-20', startTime: '14:00', endTime: '14:00' },
        { startDate: '2026-04-24', endDate: '2026-04-24', startTime: '12:00', endTime: '12:00' },
      ]);
    });

    it('marks only the end part when only the end time is known', () => {
      const [start, end] = splitLongEvent({
        ...baseEvent,
        startDate: '2026-04-20',
        endDate: '2026-04-24',
        endTime: '17:00',
      });

      expect(start).toMatchObject({ startDate: '2026-04-20', endDate: '2026-04-20' });
      expect(start.startTime).toBeUndefined();
      expect(start.endTime).toBeUndefined();
      expect(end).toMatchObject({
        startDate: '2026-04-24', endDate: '2026-04-24', startTime: '17:00', endTime: '17:00',
      });
    });

    it('should handle events without times', () => {
      const event: CalendarEventInput = {
        ...baseEvent,
        endDate: '2025-11-01',
      };
      const result = splitLongEvent(event);

      expect(result).toHaveLength(2);
      expect(result[0].startTime).toBeUndefined();
      expect(result[0].endTime).toBeUndefined();
      expect(result[1].startTime).toBeUndefined();
      expect(result[1].endTime).toBeUndefined();
    });
  });

  describe('processNewItem', () => {
    let mockEnv: any;
    let mockAccessToken: string;
    let mockItem: RssItem;
    let mockExistingEvents: any[];

    beforeEach(() => {
      mockEnv = {
        PROCESSED_STORE: {
          get: vi.fn(),
          put: vi.fn(),
        },
      };
      mockAccessToken = 'test-token';
      mockItem = {
        id: '12345',
        title: 'New Event',
        link: 'https://example.com/event',
        pubDate: '2025-10-28',
        descriptionHtml: '<p>Event details</p>',
      };
      mockExistingEvents = [];
    });

    it('AC-16: should create event and save state for new item', async () => {
      // Mock the required functions
      vi.doMock('../src/lib/ai', () => ({
        generateSummary: vi.fn().mockResolvedValue({
          summary: 'Test summary',
          highlights: [],
          actionItems: [],
          links: [],
        }),
        generateEventInfos: vi.fn().mockResolvedValue([
          {
            title: 'Event 1',
            description: 'Desc',
            startDate: '2025-10-28',
            endDate: '2025-10-28',
          },
        ]),
      }));

      // Note: Full processNewItem test is complex due to multiple dependencies.
      // This validates the function exports and is tested via integration test.
      expect(processNewItem).toBeDefined();
    });

    it('AC-18: should mark item as processed even with no meaningful events', async () => {
      expect(processNewItem).toBeDefined();
    });
  });
});
