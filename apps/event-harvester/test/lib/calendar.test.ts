import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  obtainAccessToken,
  listEvents,
  createEvent,
  type CalendarEnv,
  type GoogleCalendarEvent,
} from '../../src/lib/calendar.js';
import type { CalendarEventInput, ProcessedRecord } from '../../src/types.js';

// Mock fetch globally
const fetchMock = vi.fn();
global.fetch = fetchMock;

// Mock crypto.subtle
const mockSign = vi.fn();
const mockImportKey = vi.fn();

Object.defineProperty(global.crypto, 'subtle', {
  value: {
    sign: mockSign,
    importKey: mockImportKey,
  },
  writable: true,
});

describe('Calendar Module', () => {
  let mockEnv: CalendarEnv;

  beforeEach(() => {
    mockEnv = {
      GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({
        client_email: 'test@example.com',
        private_key: '-----BEGIN PRIVATE KEY-----\ndGVzdC1rZXk=\n-----END PRIVATE KEY-----',
      }),
      GOOGLE_CALENDAR_ID: 'test-calendar-id',
    };

    // Reset mocks
    vi.clearAllMocks();
    fetchMock.mockReset();
    mockSign.mockReset();
    mockImportKey.mockReset();

    // Default mock implementations
    mockImportKey.mockResolvedValue('mock-crypto-key');
    mockSign.mockResolvedValue(new Uint8Array([1, 2, 3, 4]));
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });



  describe('obtainAccessToken', () => {
    it('reports invalid credentials without including credential contents', async () => {
      await expect(obtainAccessToken({
        ...mockEnv,
        GOOGLE_SERVICE_ACCOUNT_JSON: 'invalid-secret-value',
      })).rejects.toThrow(/^Invalid service account JSON$/);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('should obtain access token successfully', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({
          access_token: 'test-token',
          expires_in: 3600,
          token_type: 'Bearer',
        }),
      });

      const token = await obtainAccessToken(mockEnv);
      expect(token).toBe('test-token');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('should throw error on API failure', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 400,
        text: () => Promise.resolve('Bad Request'),
      });

      await expect(obtainAccessToken(mockEnv)).rejects.toThrow('Google OAuth error: 400');
    });
  });

  describe('listEvents', () => {
    it('should list events successfully', async () => {
      const mockEvents: GoogleCalendarEvent[] = [
        { id: 'event1', summary: 'Test Event' },
      ];

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({ items: mockEvents }),
      });

      const events = await listEvents(mockEnv, 'test-token', {
        timeMin: '2023-01-01T00:00:00Z',
        timeMax: '2023-12-31T23:59:59Z',
      });

      expect(events).toEqual(mockEvents);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('includes events from the next page of the calendar', async () => {
      const first = { id: 'event1', summary: 'First event' };
      const second = { id: 'event2', summary: 'Second event' };
      fetchMock
        .mockResolvedValueOnce(Response.json({ items: [first], nextPageToken: 'next' }))
        .mockImplementationOnce(async (url: string) => {
          const params = new URL(url).searchParams;
          return Response.json({ items: params.get('pageToken') === 'next' ? [second] : [] });
        });

      const events = await listEvents(mockEnv, 'test-token', {
        timeMin: '2023-01-01T00:00:00Z',
        timeMax: '2023-12-31T23:59:59Z',
      });

      expect(events).toEqual([first, second]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('should return empty array when no events', async () => {
      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve({}),
      });

      const events = await listEvents(mockEnv, 'test-token', {
        timeMin: '2023-01-01T00:00:00Z',
        timeMax: '2023-12-31T23:59:59Z',
      });

      expect(events).toEqual([]);
    });

    it('should throw error on API failure', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 403,
        text: () => Promise.resolve('Forbidden'),
      });

      await expect(listEvents(mockEnv, 'test-token', {
        timeMin: '2023-01-01T00:00:00Z',
        timeMax: '2023-12-31T23:59:59Z',
      })).rejects.toThrow('Google Calendar list error 403');
      expect(log).toHaveBeenCalledExactlyOnceWith('Failed to list events — HTTP 403');
      log.mockRestore();
    });
  });

  describe('createEvent', () => {
    it('should create event successfully', async () => {
      const mockEvent: GoogleCalendarEvent = {
        id: 'new-event-id',
        htmlLink: 'https://www.google.com/calendar/event?eid=bmV3LWV2ZW50LWlkIHRlc3QtY2FsZW5kYXItaWQ',
        summary: 'Test Event',
        description: 'Test Description',
        start: { date: '2023-01-01' },
        end: { date: '2023-01-02' },
      };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockEvent),
      });

      const input: CalendarEventInput = {
        title: 'Test Event',
        description: 'Test Description',
        startDate: '2023-01-01',
        endDate: '2023-01-01',
      };

      const meta: ProcessedRecord = {
        eventId: 'test-event-id',
        nttNo: '123',
        processedAt: '2023-01-01T00:00:00Z',
        hash: 'test-hash',
        feedId: 'bbs28',
      };

      const result = await createEvent(mockEnv, 'test-token', { eventId: 'new-event-id', input, meta });

      expect(result).toEqual(mockEvent);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      const callArgs = fetchMock.mock.calls[0];
      const body = JSON.parse(callArgs[1].body);

      expect(body.summary).toBe('Test Event');
      expect(body.description).toBe('Test Description');
      expect(body.start.date).toBe('2023-01-01');
      expect(body.end.date).toBe('2023-01-02'); // endDate + 1 day
      expect(body.extendedProperties.private).toEqual({
        nttNo: '123',
        hash: 'test-hash',
        summaryHash: 'test-hash',
        feedId: 'bbs28',
        knueHarvestId: 'new-event-id',
      });
    });

    it('should throw error on API failure', async () => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {});
      fetchMock.mockResolvedValueOnce({
        ok: false,
        status: 500,
        text: () => Promise.resolve('Internal Server Error'),
      });

      const input: CalendarEventInput = {
        title: 'Test Event',
        description: 'Test Description',
        startDate: '2023-01-01',
        endDate: '2023-01-01',
      };

      const meta: ProcessedRecord = {
        eventId: 'test-event-id',
        nttNo: '123',
        processedAt: '2023-01-01T00:00:00Z',
        hash: 'test-hash',
        feedId: 'bbs28',
      };

      await expect(createEvent(mockEnv, 'test-token', { eventId: 'new-event-id', input, meta }))
        .rejects.toThrow('Google Calendar create error 500');
      expect(log).toHaveBeenCalledExactlyOnceWith('Failed to create calendar event — HTTP 500');
      log.mockRestore();
    });

    describe('retrying an application-assigned event ID', () => {
      const eventId = '8abcdef123';
      const input: CalendarEventInput = {
        title: 'Test Event',
        description: 'Test Description',
        startDate: '2023-01-01',
        endDate: '2023-01-01',
      };
      const meta: ProcessedRecord = {
        eventId: '',
        nttNo: '123',
        processedAt: '2023-01-01T00:00:00Z',
        hash: 'test-hash',
        feedId: 'bbs28',
      };

      it('AC-4: sets the stable ID and reconciles an ambiguous insert after 409', async () => {
        const event: GoogleCalendarEvent = {
          id: eventId,
          extendedProperties: { private: { knueHarvestId: eventId, nttNo: '123', feedId: 'bbs28' } },
        };
        fetchMock
          .mockResolvedValueOnce(new Response(null, { status: 409 }))
          .mockResolvedValueOnce(Response.json(event));

        await expect(createEvent(mockEnv, 'test-token', { eventId, input, meta }))
          .resolves.toEqual({ ...event, recovered: true });

        const [, insert] = fetchMock.mock.calls[0];
        expect(JSON.parse(insert.body)).toMatchObject({
          id: eventId,
          extendedProperties: { private: { knueHarvestId: eventId, nttNo: '123', feedId: 'bbs28' } },
        });
        expect(insert.signal).toBeInstanceOf(AbortSignal);
        expect(fetchMock.mock.calls[1][0]).toBe(
          `https://www.googleapis.com/calendar/v3/calendars/test-calendar-id/events/${eventId}`,
        );
      });

      it.each([
        ['another post', '456', 'bbs28', 'confirmed'],
        ['another feed', '123', 'bbs50', 'confirmed'],
        ['a cancelled event', '123', 'bbs28', 'cancelled'],
      ])('AC-4: rejects a conflict with %s', async (_reason, nttNo, feedId, status) => {
        fetchMock
          .mockResolvedValueOnce(new Response(null, { status: 409 }))
          .mockResolvedValueOnce(Response.json({
            id: eventId, status,
            extendedProperties: { private: { knueHarvestId: eventId, nttNo, feedId } },
          }));

        await expect(createEvent(mockEnv, 'test-token', { eventId, input, meta }))
          .rejects.toThrow('Google Calendar event ownership mismatch');
      });
    });

    it('AC-1: should include single attachment in request body with supportsAttachments query param', async () => {
      const mockEvent: GoogleCalendarEvent = { id: 'new-event-id' };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockEvent),
      });

      const input: CalendarEventInput = {
        title: 'Test Event',
        description: 'Test Description',
        startDate: '2023-01-01',
        endDate: '2023-01-01',
      };

      const meta: ProcessedRecord = {
        eventId: 'test-event-id',
        nttNo: '123',
        processedAt: '2023-01-01T00:00:00Z',
        hash: 'test-hash',
        feedId: 'bbs28',
      };

      const attachment = {
        fileUrl: 'https://example.com/file.pdf',
        mimeType: 'application/pdf',
        title: 'Test PDF',
      };

      await createEvent(mockEnv, 'test-token', { eventId: 'new-event-id', input, meta, attachment });

      const callArgs = fetchMock.mock.calls[0];
      const url = callArgs[0] as string;
      const body = JSON.parse(callArgs[1].body);

      expect(url).toContain('supportsAttachments=true');
      expect(body.attachments).toEqual([attachment]);
    });

    it('AC-2: should not include attachments field when undefined and no supportsAttachments param', async () => {
      const mockEvent: GoogleCalendarEvent = { id: 'new-event-id' };

      fetchMock.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockEvent),
      });

      const input: CalendarEventInput = {
        title: 'Test Event',
        description: 'Test Description',
        startDate: '2023-01-01',
        endDate: '2023-01-01',
      };

      const meta: ProcessedRecord = {
        eventId: 'test-event-id',
        nttNo: '123',
        processedAt: '2023-01-01T00:00:00Z',
        hash: 'test-hash',
        feedId: 'bbs28',
      };

      await createEvent(mockEnv, 'test-token', { eventId: 'new-event-id', input, meta });

      const callArgs = fetchMock.mock.calls[0];
      const url = callArgs[0] as string;
      const body = JSON.parse(callArgs[1].body);

      expect(url).not.toContain('supportsAttachments');
      expect(body.attachments).toBeUndefined();
    });
  });
});
