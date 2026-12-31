import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { processNewItem, run, type Env } from '../src/index.js';
import type { StateStore } from '../src/lib/state.js';
import type { GoogleCalendarEvent } from '../src/lib/calendar.js';
import type { ProcessedRecord, RssItem } from '../src/types.js';

// One item through the real modules, observed only at the outbound requests and the state store.

const FEED_ID = 'bbs28';
const GATEWAY = 'https://gateway.ai.cloudflare.com/v1/test/knue/openai/chat/completions';
const EVENTS_URL = 'https://www.googleapis.com/calendar/v3/calendars/test%40calendar/events';
const IMAGE_URL = 'https://www.knue.ac.kr/poster';
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const NOW = new Date('2026-04-16T03:00:00Z');

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const ascii = (text: string) => [...text].map((char) => char.charCodeAt(0));

function paddedPng(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  bytes.set(PNG);
  return bytes;
}

function streamed(bytes: Uint8Array): Response {
  return new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(bytes.slice(0, 1024));
      controller.enqueue(bytes.slice(1024));
      controller.close();
    },
  }));
}

function memoryState() {
  const records = new Map<string, ProcessedRecord>();
  const plans = new Map<string, unknown>();
  const store: StateStore = {
    getProcessedRecord: async (_feed, id) => records.get(id) ?? null,
    getMaxProcessedId: async () => 0,
    updateMaxProcessedId: async () => {},
    getItemFailureCount: async () => 0,
    recordItemFailure: async () => 1,
    clearItemFailureCount: async () => {},
    getPendingPlan: async (_feed, id) => structuredClone(plans.get(id)) ?? null,
    listPendingPlans: async () => [...plans].map(([nttNo, plan]) => ({ nttNo, plan })),
    putPendingPlan: async (_feed, id, plan) => { plans.set(id, structuredClone(plan)); },
    completeItem: async (_feed, id, record) => { records.set(id, record); plans.delete(id); },
  };
  return { store, records, plans };
}

interface Sent {
  url: string;
  init: RequestInit;
}

describe('one item through the real modules', () => {
  let state: ReturnType<typeof memoryState>;
  let env: Env;
  let sent: Sent[];
  let telegram: () => Response;
  let image: () => Response;
  let insert: (id: string, event: object) => Response;
  let lookup: (id: string) => Response;
  let ocr: () => Response;
  let denied: string | undefined;
  let status: number;
  let extracted: Record<string, unknown>;
  let answer: (name: string, prompt: string) => unknown;

  const item = (attachment?: RssItem['attachment']): RssItem => ({
    id: '70',
    title: '행사',
    link: 'https://www.knue.ac.kr/notice?nttNo=70',
    pubDate: '2026-04-16',
    descriptionHtml: '<p>본문</p>',
    attachment,
  });
  const completion = (content: unknown) => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(content) } }],
  });
  const requestName = (init: RequestInit) =>
    JSON.parse(init.body as string).response_format.json_schema.name as string;
  const sentTo = (prefix: string) => sent.filter(({ url }) => url.startsWith(prefix));
  const gatewayCall = (name: string) =>
    sentTo(GATEWAY).find(({ init }) => requestName(init) === name);
  const process = (post: RssItem) => processNewItem(env, FEED_ID, post, 'token', [], 0.85);

  beforeEach(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    state = memoryState();
    env = {
      state: state.store,
      AI_GATEWAY_URL: GATEWAY,
      AI_GATEWAY_TOKEN: 'gateway-token',
      OPENAI_MODEL: 'model',
      GOOGLE_CALENDAR_ID: 'test@calendar',
      GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
      TELEGRAM_BOT_TOKEN: 'bot',
      TELEGRAM_USER_ID: 'chat',
    };
    sent = [];
    telegram = () => Response.json({ ok: true });
    denied = undefined;
    image = () => new Response(new Uint8Array(PNG));
    insert = (id) => Response.json({ id });
    lookup = () => new Response(null, { status: 500 });
    ocr = () => completion({ extractedText: '포스터 글자' });
    extracted = {
      title: '세미나', description: '설명', startDate: '2026-04-20', endDate: '2026-04-20',
      startTime: '09:00', endTime: '10:00',
    };
    answer = (name) => name === 'announcement_summary'
      ? { summary: '요약', highlights: [], actionItems: [], links: [] }
      : { events: [extracted] };
    vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      sent.push({ url, init });
      if (url === GATEWAY) {
        const name = requestName(init);
        if (name === denied) return new Response('private gateway body', { status });
        return name === 'announcement_image_text' ? ocr() : completion(answer(name, init.body as string));
      }
      if (url.startsWith(EVENTS_URL)) {
        return init.method === 'POST'
          ? insert(JSON.parse(init.body as string).id, JSON.parse(init.body as string))
          : lookup(url.split('/').at(-1)!);
      }
      if (url.startsWith('https://api.telegram.org/')) return telegram();
      if (url.startsWith('https://oauth2.googleapis.com/')) return Response.json({ access_token: 'token' });
      return image();
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  describe('calendar insert', () => {
    it.each(['request', 'body'])('recovers a lost insert response before the next matching post (%s)', async (stage) => {
      insert = (_id, event) => {
        lookup = () => Response.json(event);
        if (stage === 'body') return new Response('{');
        throw new DOMException('Timed out', 'TimeoutError');
      };
      const existing: GoogleCalendarEvent[] = [];
      const first = { ...item(), id: '71' };

      await processNewItem(env, FEED_ID, first, 'token', existing, 0.85);
      await processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);

      const calls = sentTo(EVENTS_URL);
      expect(calls).toHaveLength(2);
      expect(calls[1].url).toBe(`${EVENTS_URL}/${state.records.get(first.id)?.eventId}`);
      expect(calls[1].init.signal).not.toBe(calls[0].init.signal);
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
      expect(state.plans.size).toBe(0);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(1);
    });

    it.each([502, 504])('checks a committed insert behind HTTP %i before the next post', async (status) => {
      await useServiceAccount();
      const saved = new Map<string, object>();
      lookup = (id) => Response.json(saved.get(id) ?? { items: [] });
      image = () => new Response(`<rss><channel>${['71', '70'].map((id) =>
        `<item><title>Workshop</title><link>https://example.test/?nttNo=${id}</link></item>`,
      ).join('')}</channel></rss>`);
      insert = (id, event) => {
        saved.set(id, event);
        return saved.size === 1 ? new Response(null, { status }) : Response.json(event);
      };

      const stats = await run(env, [feed]);

      expect(saved.size).toBe(1);
      expect(stats).toMatchObject({ processed: 2, created: 1, itemFailed: 0 });
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
      expect(state.plans.size).toBe(0);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(1);
    });

    it('retains the plan and gateway error when the insert cannot be confirmed', async () => {
      insert = () => new Response('Gateway timeout', { status: 504 });
      lookup = () => new Response(null, { status: 404 });

      await expect(process(item())).rejects.toThrow('Google Calendar create error 504');

      expect(sentTo(EVENTS_URL)).toHaveLength(2);
      expect(state.plans.has('70')).toBe(true);
      expect(state.records.size).toBe(0);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(0);
    });

    it.each(['foreign', 'missing', 'expired'])('keeps an unconfirmed insert retryable (%s)', async (scenario) => {
      const error = new TypeError('Connection lost');
      insert = () => {
        if (scenario === 'expired') vi.setSystemTime(NOW.getTime() + 1000);
        throw error;
      };
      lookup = (id) => scenario === 'foreign'
        ? Response.json({ id, extendedProperties: { private: { knueHarvestId: id, nttNo: '71', feedId: FEED_ID } } })
        : new Response(null, { status: 404 });

      await expect(processNewItem(env, FEED_ID, item(), 'token', [], 0.85, NOW.getTime() + 1000))
        .rejects.toBe(error);

      expect(sentTo(EVENTS_URL)).toHaveLength(scenario === 'expired' ? 1 : 2);
      expect(state.plans.has('70')).toBe(true);
      expect(state.records.size).toBe(0);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(0);
    });

    it('matches a partial insert in the same run but respects a deletion before a failed retry', async () => {
      const first = { ...item(), id: '71' };
      const second = { ...extracted, title: 'Second', startTime: '12:00', endTime: '13:00' };
      const single = answer;
      insert = (_id, event) => 'summary' in event && event.summary === 'Second'
        ? new Response(null, { status: 503 })
        : Response.json(event);
      answer = (name, prompt) => name === 'announcement_summary'
        ? single(name, prompt)
        : { events: [extracted, second] };

      const existing: GoogleCalendarEvent[] = [];
      await expect(processNewItem(env, FEED_ID, first, 'token', existing, 0.85)).rejects.toThrow();
      expect(state.plans.has(first.id)).toBe(true);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(0);
      answer = single;
      await processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
      expect(sentTo(EVENTS_URL)).toHaveLength(2);

      // The next run lists an empty calendar after the first event was deleted.
      const afterDeletion: GoogleCalendarEvent[] = [];
      await expect(processNewItem(env, FEED_ID, first, 'token', afterDeletion, 0.85)).rejects.toThrow();
      await processNewItem(env, FEED_ID, { ...item(), id: '72' }, 'token', afterDeletion, 0.85);
      expect(state.records.get('72')?.eventId).toMatch(/^[0-9a-f]{64}$/);
      expect(sentTo(EVENTS_URL)).toHaveLength(4);
    });

    // Trace: AC-1, AC-2
    it.each([
      ['deleted', '2026-04-20', false, 'cancelled'],
      ['not found', '2026-04-20', false, 404],
      ['gone', '2026-04-20', false, 410],
      ['still listed', '2026-04-20', true, null],
      ['outside the listing window', '2027-05-01', false, null],
      ['now recurring', '2026-04-20', false, 'confirmed'],
      ['moved past the window', '2026-04-20', false, 'confirmed'],
      ['unavailable', '2026-04-20', false, 503],
    ] as const)('handles a successful retry when the first event is %s', async (scenario, date, listed, status) => {
      const first = { ...extracted, startDate: date, endDate: date };
      const second = { ...extracted, title: 'Second', startTime: '12:00', endTime: '13:00' };
      const summary = answer;
      let events: Record<string, unknown>[] = [first, second];
      answer = (name, prompt) => name === 'announcement_summary' ? summary(name, prompt) : { events };
      const existing: GoogleCalendarEvent[] = [];
      insert = (_id, event) => 'summary' in event && event.summary === 'Second'
        ? new Response(null, { status: 503 })
        : Response.json(event);
      const attempt = (id: string) => processNewItem(env, FEED_ID, { ...item(), id }, 'token', existing, 0.85);
      await expect(attempt('71')).rejects.toThrow('503');

      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const savedId = existing[0].id;
      if (!listed) existing.length = 0;
      if (scenario === 'now recurring') existing.push({ id: `${savedId}_20260420T000000Z` });
      lookup = (id) => typeof status === 'number' ? new Response(null, { status }) : Response.json({ id, status });
      insert = (_id, event) => Response.json(event);
      expect(await attempt('71')).toHaveLength(2);
      if (status === 503) {
        expect(warn).toHaveBeenCalledExactlyOnceWith('Could not check saved event for deletion — Calendar lookup error 503');
      }
      const reads = sentTo(EVENTS_URL).filter(({ init }) => init.method !== 'POST');
      expect(reads.map(({ url }) => url)).toEqual(status ? [`${EVENTS_URL}/${savedId}`] : []);
      const alerts = sentTo('https://api.telegram.org/').map(({ init }) => JSON.parse(init.body as string).text);
      expect(alerts.at(-1)).toContain('Second');
      const deleted = status === 'cancelled' || status === 404 || status === 410;
      expect(alerts).toHaveLength(deleted ? 1 : 2);
      events = [first];
      expect(await attempt('72')).toHaveLength(status ? 1 : 0);
      expect(sentTo(EVENTS_URL).length - reads.length).toBe(status ? 4 : 3);
    });

    // Trace: AC-1
    // Trace: AC-1, AC-2
    it.each([
      ['first pass', '2026-04-25'],
      ['retry', '2026-04-25'],
      ['first pass', '2026-04-24'],
      ['retry', '2026-04-24'],
    ])('checks each split date on %s with deadline %s', async (phase, endDate) => {
      extracted = { ...extracted, title: 'Spring workshop registration', startTime: null, endTime: null, endDate };
      const existing: GoogleCalendarEvent[] = [];
      const processPost = (id: string) =>
        processNewItem(env, FEED_ID, { ...item(), id }, 'token', existing, 0.85);
      if (phase === 'retry') {
        insert = () => new Response(null, { status: 503 });
        await expect(processPost('70')).rejects.toThrow();
        expect(state.plans.has('70')).toBe(true);
      }

      insert = (_id, event) => Response.json(event);
      extracted.endDate = '2026-04-24';
      await processPost('71');
      extracted.endDate = endDate;
      sent = [];
    denied = undefined;
      await processPost('70');

      const distinct = endDate !== '2026-04-24';
      expect(existing.map(event => event.start?.date)).toEqual([
        '2026-04-20', '2026-04-24', ...(distinct ? [endDate] : []),
      ]);
      expect(sentTo(EVENTS_URL)).toHaveLength(distinct ? 1 : 0);
      expect(sentTo('https://api.telegram.org/')).toHaveLength(distinct ? 1 : 0);
      expect(state.records.get('70')?.eventId).toBe(distinct ? existing[2].id : 'duplicate-skip');
      expect(state.plans.size).toBe(0);
    });

    // Trace: AC-1 — Plans written before splitOtherDate still contain both markers.
    it('recognizes a legacy split plan when another post succeeded after New Year', async () => {
      vi.setSystemTime(new Date('2026-12-31T14:59:00Z'));
      extracted = {
        title: '연수', description: '설명', startDate: '2026-12-15', endDate: '2027-12-20',
      };
      insert = () => new Response(null, { status: 503 });
      await expect(process(item())).rejects.toThrow('503');
      const plan = state.plans.get('70') as { events: { input: { splitOtherDate?: string } }[] };
      for (const part of plan.events) delete part.input.splitOtherDate;

      vi.setSystemTime(new Date('2026-12-31T15:15:00Z'));
      insert = (_id, event) => Response.json(event);
      const existing: GoogleCalendarEvent[] = [];
      await processNewItem(env, FEED_ID, { ...item(), id: '71' }, 'token', existing, 0.85);
      await processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);

      expect(existing.map(event => event.summary)).toEqual(['연수 (~12-20)', '연수 (2026-12-15~)']);
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
      expect(state.plans.size).toBe(0);
    });

    it('uses the saved Korean year when two starts have the same month and day', async () => {
      const part = (title: string, date: string) => ({
        input: { title, description: '설명', startDate: date, endDate: date },
        hash: title,
        meta: { eventId: '', nttNo: '70', processedAt: '2025-12-31T15:01:00Z', hash: title, feedId: FEED_ID },
      });
      state.plans.set('70', {
        rssUrl: item().link,
        events: [
          part('연수 (~2027-12-20)', '2025-12-15'),
          part('연수 (2025-12-15~)', '2027-12-20'),
          part('연수 (~2027-12-20)', '2026-12-15'),
          part('연수 (12-15~)', '2027-12-20'),
        ],
      });
      insert = (_id, event) => Response.json(event);
      const events = await process(item());
      expect(events.at(-1)?.extendedProperties?.private?.splitOtherDate).toBe('2026-12-15');
    });

    // Trace: AC-2, AC-3 — A retry must use the saved labels, dates and insert ID.
    it('keeps both endpoints of a 370-day event through a New Year retry', async () => {
      vi.setSystemTime(new Date('2026-12-31T14:59:00Z'));
      extracted = {
        title: '연수', description: '설명', startDate: '2026-12-15', endDate: '2027-12-20',
      };
      insert = () => new Response(null, { status: 503 });
      await expect(process(item())).rejects.toThrow('503');
      const failed = JSON.parse(sentTo(EVENTS_URL)[0].init.body as string);

      vi.setSystemTime(new Date('2026-12-31T15:15:00Z'));
      insert = (_id, event) => Response.json(event);
      const existing: GoogleCalendarEvent[] = [];
      await processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);
      expect(existing[0].id).toBe(failed.id);
      expect(existing.map(event => event.summary)).toEqual(['연수 (~2027-12-20)', '연수 (12-15~)']);
      expect(existing.map(event => event.extendedProperties?.private?.splitOtherDate))
        .toEqual(['2027-12-20', '2026-12-15']);

      await processNewItem(env, FEED_ID, { ...item(), id: '71' }, 'token', existing, 0.85);
      expect(state.records.get('71')?.eventId).toBe('duplicate-skip');
      expect(sentTo(EVENTS_URL)).toHaveLength(3);
    });

    // Trace: AC-1 — Calendar stores the day after the last included date.
    it.each(['first pass', 'retry'])('keeps different all-day deadlines with a shared start on %s', async (phase) => {
      extracted = { ...extracted, startTime: null, endTime: null, endDate: '2026-04-22' };
      const existing: GoogleCalendarEvent[] = [];
      const post = (id: string) => processNewItem(env, FEED_ID, { ...item(), id }, 'token', existing, 0.85);
      if (phase === 'retry') {
        insert = () => new Response(null, { status: 503 });
        await expect(post('70')).rejects.toThrow('503');
      }

      insert = (_id, event) => Response.json(event);
      extracted.endDate = '2026-04-21';
      await post('71');
      extracted.endDate = '2026-04-22';
      await post('70');
      await post('72');

      expect(existing.map(event => event.end?.date)).toEqual(['2026-04-22', '2026-04-23']);
      expect(state.records.get('70')?.eventId).toBe(existing[1].id);
      expect(state.records.get('72')?.eventId).toBe('duplicate-skip');
      expect(sentTo('https://api.telegram.org/')).toHaveLength(2);
    });

    it('keeps unrelated posts with the same number in different feeds distinct', async () => {
      const existing: GoogleCalendarEvent[] = [];
      insert = (_id, event) => Response.json(event);
      await processNewItem(env, 'bbs50', item(), 'token', existing, 0.85);

      extracted = { ...extracted, title: 'Workshop', startDate: '2026-04-22', endDate: '2026-04-22' };
      await processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);

      const inserts = sentTo(EVENTS_URL).map(({ init }) => JSON.parse(init.body as string));
      expect(inserts.map(event => event.summary)).toEqual(['세미나', 'Workshop']);
      expect(inserts[1].id).not.toBe(inserts[0].id);
    });

    it('finishes a saved plan without duplicating another post that succeeded meanwhile', async () => {
      await useServiceAccount();
      const listed: GoogleCalendarEvent[] = [];
      lookup = () => Response.json({ items: listed });
      image = () => new Response(`<rss><channel>${['71', '70'].map((id) =>
        `<item><title>Workshop</title><link>https://example.test/?nttNo=${id}</link></item>`,
      ).join('')}</channel></rss>`);
      let attempts = 0;
      insert = (_id, event) => {
        if (++attempts === 1) return new Response(null, { status: 503 });
        listed.push(event as GoogleCalendarEvent);
        return Response.json(event);
      };

      expect(await run(env, [feed])).toMatchObject({ created: 1, itemFailed: 1 });
      expect(state.plans.has('71')).toBe(true);
      expect(await run(env, [feed])).toMatchObject({ created: 0, itemFailed: 0 });

      expect(attempts).toBe(2);
      expect(state.plans.size).toBe(0);
      expect(state.records.get('71')?.eventId).toBe('duplicate-skip');
      expect(sentTo('https://api.telegram.org/')).toHaveLength(1);
    });

    // Trace: AC-2, AC-3
    it('preserves IDs and alerts across a skipped retry and another interruption', async () => {
      const second = { ...extracted, title: 'Second', startTime: '12:00', endTime: '13:00' };
      const third = { ...extracted, title: 'Third', startTime: '14:00', endTime: '15:00' };
      const single = answer;
      answer = (name, prompt) => name === 'announcement_summary'
        ? single(name, prompt)
        : { events: [extracted, second, third] };
      insert = () => new Response(null, { status: 503 });
      await expect(process(item())).rejects.toThrow('503');
      const first = JSON.parse(sentTo(EVENTS_URL)[0].init.body as string);
      const existing = [{
        ...first, id: 'other', extendedProperties: { private: { feedId: FEED_ID, nttNo: '71' } },
      }];
      const retry = () => processNewItem(env, FEED_ID, item(), 'token', existing, 0.85);
      insert = (id, event) => 'summary' in event && event.summary === 'Third'
        ? new Response(null, { status: 503 })
        : Response.json({ ...event, htmlLink: `https://calendar.test/${id}` });
      await expect(retry()).rejects.toThrow('503');
      expect(sentTo('https://api.telegram.org/')).toHaveLength(0);

      insert = (id, event) => Response.json({ ...event, htmlLink: `https://calendar.test/${id}` });
      expect(await retry()).toHaveLength(2);
      const attempts = sentTo(EVENTS_URL).map(({ init }) => JSON.parse(init.body as string));
      expect(attempts.map(({ summary }) => summary)).toEqual([first.summary, 'Second', 'Third', 'Third']);
      expect(new Set(attempts.map(({ id }) => id)).size).toBe(3);
      expect(attempts[3].id).toBe(attempts[2].id);
      const alerts = sentTo('https://api.telegram.org/').map(({ init }) => JSON.parse(init.body as string).text);
      expect(alerts).toEqual([expect.stringContaining('Second'), expect.stringContaining('Third')]);
      expect(alerts[0].replaceAll('\\', '')).toContain(`[바로가기](https://calendar.test/${attempts[1].id})`);
      expect(alerts[1].replaceAll('\\', '')).toContain(`[바로가기](https://calendar.test/${attempts[3].id})`);
    });

    it('sends the whole event with its source properties and attachment', async () => {
      await process(item({ filename: 'plan.pdf', url: 'https://www.knue.ac.kr/plan' }));

      const [{ url, init }] = sentTo(EVENTS_URL);
      expect(url).toBe(`${EVENTS_URL}?supportsAttachments=true`);
      expect(init.headers).toEqual({ Authorization: 'Bearer token', 'Content-Type': 'application/json' });
      const id = expect.stringMatching(/^[0-9a-f]{64}$/);
      const hash = state.records.get('70')!.hash;
      const body = JSON.parse(init.body as string);
      expect(body).toEqual({
        id,
        summary: '세미나',
        description: '요약\n\n관련 링크:\n- https://www.knue.ac.kr/notice?nttNo=70',
        start: { dateTime: '2026-04-20T09:00:00+09:00' },
        end: { dateTime: '2026-04-20T10:00:00+09:00' },
        extendedProperties: {
          private: { nttNo: '70', hash, summaryHash: hash, feedId: FEED_ID, knueHarvestId: id },
        },
        attachments: [
          { fileUrl: 'https://www.knue.ac.kr/plan', mimeType: 'application/pdf', title: 'plan.pdf' },
        ],
      });
      expect(body.extendedProperties.private.knueHarvestId).toBe(body.id);
    });

    it('sends no attachment field or parameter without an attachment', async () => {
      await process(item());

      const [{ url, init }] = sentTo(EVENTS_URL);
      expect(url).toBe(EVENTS_URL);
      expect(JSON.parse(init.body as string)).not.toHaveProperty('attachments');
    });

    it('keeps the stored plan and record shapes', async () => {
      const saved: unknown[] = [];
      const put = state.store.putPendingPlan;
      state.store.putPendingPlan = async (feed, id, plan) => {
        saved.push(structuredClone(plan));
        await put(feed, id, plan);
      };
      await process(item({ filename: 'plan.pdf', url: 'https://www.knue.ac.kr/plan' }));

      const { hash } = state.records.get('70')!;
      const { id } = JSON.parse(sentTo(EVENTS_URL)[0].init.body as string);
      const plan = {
        events: [{
          input: {
            title: '세미나',
            description: '요약\n\n관련 링크:\n- https://www.knue.ac.kr/notice?nttNo=70',
            startDate: '2026-04-20', endDate: '2026-04-20', startTime: '09:00', endTime: '10:00',
          },
          hash,
          meta: { eventId: '', nttNo: '70', processedAt: NOW.toISOString(), hash, feedId: FEED_ID },
        }],
        attachment: {
          fileUrl: 'https://www.knue.ac.kr/plan', mimeType: 'application/pdf', title: 'plan.pdf',
        },
        rssUrl: 'https://www.knue.ac.kr/notice?nttNo=70',
        lastAttemptedAt: NOW.getTime(),
      };
      expect(saved).toEqual([{ ...plan, confirmedEvents: [] }, { ...plan, confirmedEvents: [{ id }] }]);
      expect(state.records.get('70')).toEqual({
        eventId: id, nttNo: '70', processedAt: NOW.toISOString(), hash, feedId: FEED_ID,
      });
    });

    it.each([
      ['one day', '2026-04-24', [
        [{ dateTime: '2026-04-24T17:00:00+09:00' }, { dateTime: '2026-04-24T17:00:00+09:00' }],
      ]],
      ['three days', '2026-04-22', [
        [{ dateTime: '2026-04-22T00:00:00+09:00' }, { dateTime: '2026-04-24T17:00:00+09:00' }],
      ]],
      ['five days', '2026-04-20', [
        [{ date: '2026-04-20' }, { date: '2026-04-21' }],
        [{ dateTime: '2026-04-24T17:00:00+09:00' }, { dateTime: '2026-04-24T17:00:00+09:00' }],
      ]],
    ])('keeps the only stated end time of an event of %s', async (_name, startDate, expected) => {
      extracted = { ...extracted, startDate, endDate: '2026-04-24', startTime: null, endTime: '17:00' };

      await process(item());

      const times = sentTo(EVENTS_URL).map(({ init }) => {
        const { start, end } = JSON.parse(init.body as string);
        return [start, end];
      });
      expect(times).toEqual(expected);
    });

    it.each([
      ['one day', '2026-04-20', [
        [{ dateTime: '2026-04-20T09:00:00+09:00' }, { dateTime: '2026-04-20T09:00:00+09:00' }],
      ]],
      ['three days', '2026-04-22', [
        [{ dateTime: '2026-04-20T09:00:00+09:00' }, { dateTime: '2026-04-22T09:00:00+09:00' }],
      ]],
      ['five days', '2026-04-24', [
        [{ dateTime: '2026-04-20T09:00:00+09:00' }, { dateTime: '2026-04-20T09:00:00+09:00' }],
        [{ date: '2026-04-24' }, { date: '2026-04-25' }],
      ]],
    ])('keeps the only stated start time of an event of %s', async (_name, endDate, expected) => {
      extracted = { ...extracted, endDate, startTime: '09:00', endTime: null };

      await process(item());

      const times = sentTo(EVENTS_URL).map(({ init }) => {
        const { start, end } = JSON.parse(init.body as string);
        return [start, end];
      });
      expect(times).toEqual(expected);
    });

    it('resumes a saved split plan whose parts end before they start', async () => {
      const part = (title: string, date: string) => ({
        input: { title, description: '설명', startDate: date, endDate: date, startTime: '14:00', endTime: '12:00' },
        hash: title,
        meta: { eventId: '', nttNo: '70', processedAt: NOW.toISOString(), hash: title, feedId: FEED_ID },
      });
      state.plans.set('70', {
        events: [part('연수 (~04-24)', '2026-04-20'), part('연수 (04-20~)', '2026-04-24')],
        rssUrl: 'https://www.knue.ac.kr/notice?nttNo=70',
      });

      await process(item());

      const times = sentTo(EVENTS_URL).map(({ init }) => {
        const { start, end } = JSON.parse(init.body as string);
        return [start.dateTime, end.dateTime];
      });
      expect(times).toEqual([
        ['2026-04-20T14:00:00+09:00', '2026-04-20T14:00:00+09:00'],
        ['2026-04-24T12:00:00+09:00', '2026-04-24T12:00:00+09:00'],
      ]);
      expect(state.records.has('70')).toBe(true);
      expect(state.plans.has('70')).toBe(false);
    });

    // Trace: AC-3
    it('reconciles a timed-out insert even when another post also matches', async () => {
      insert = () => new Response(null, { status: 503 });
      await expect(process(item())).rejects.toThrow('503');
      const own = JSON.parse(sentTo(EVENTS_URL)[0].init.body as string);
      const other = {
        ...own, id: 'other', extendedProperties: { private: { feedId: FEED_ID, nttNo: '71' } },
      };
      insert = () => new Response(null, { status: 409 });
      lookup = () => Response.json(own);

      const result = await processNewItem(env, FEED_ID, item(), 'token', [other, own], 0.85);

      expect(result).toEqual([{ ...own, recovered: true }]);
      expect(state.records.get('70')?.eventId).toBe(own.id);
    });

    it('recovers its own event after a conflict', async () => {
      insert = () => new Response(null, { status: 409 });
      lookup = (id) => Response.json({
        id, extendedProperties: { private: { knueHarvestId: id, nttNo: '70', feedId: FEED_ID } },
      });

      const [event] = await process(item({ filename: 'plan.pdf', url: 'https://www.knue.ac.kr/plan' }));

      expect(event.recovered).toBe(true);
      expect(sentTo(EVENTS_URL)[1].url).toBe(`${EVENTS_URL}/${event.id}`);
    });

    it.each([
      ['the link Google returned', 'https://calendar.test/event', () => 'https://calendar.test/event'],
      ['a link built from the event and calendar IDs', undefined, (id: string) =>
        `https://calendar.google.com/calendar/u/0/r/event?eid=${
          Buffer.from(`${id} test@calendar`).toString('base64url')}`],
    ])('notifies with %s', async (_name, htmlLink, expected) => {
      insert = (id) => Response.json({ id, htmlLink });

      const [event] = await process(item());

      const [{ init }] = sentTo('https://api.telegram.org/');
      const text = (JSON.parse(init.body as string).text as string).replaceAll('\\', '');
      expect(text).toContain(`캘린더 링크:*\n[바로가기](${expected(event.id)})`);
    });
  });

  describe('announcement image', () => {
    const poster = { filename: 'poster.png', url: IMAGE_URL };

    beforeEach(() => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it.each([
      ['image/png', PNG],
      ['image/jpeg', [0xff, 0xd8, 0xff, 0xe0]],
      ['image/gif', ascii('GIF87a')],
      ['image/gif', ascii('GIF89a')],
      ['image/webp', ascii('RIFF0000WEBP')],
    ])('reads %s by its content', async (mimeType, bytes) => {
      image = () => new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'text/plain' } });

      await process(item(poster));

      const [{ init }] = sentTo(IMAGE_URL);
      expect(init.headers).toEqual({ 'User-Agent': 'knue-event-harvester/1.0' });
      expect(init.redirect).toBe('manual');
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(gatewayCall('announcement_image_text')!.init.body).toContain(
        `data:${mimeType};base64,${Buffer.from(bytes).toString('base64')}`,
      );
      expect(gatewayCall('announcement_events')!.init.body).toContain('포스터 글자');
    });

    it('accepts an image of exactly the size limit', async () => {
      image = () => streamed(paddedPng(MAX_IMAGE_BYTES));
      await process(item(poster));
      expect(gatewayCall('announcement_image_text')).toBeDefined();
    });

    it.each<[string, () => Response]>([
      ['is not found', () => new Response(null, { status: 404 })],
      ['redirects', () => new Response(null, { status: 302, headers: { Location: 'https://example.com' } })],
      ['declares a size over the limit', () => new Response(new Uint8Array(PNG), {
        headers: { 'Content-Length': String(MAX_IMAGE_BYTES + 1) },
      })],
      ['streams more than the limit', () => streamed(paddedPng(MAX_IMAGE_BYTES + 1))],
      ['has no body', () => new Response(null)],
      ['is empty', () => new Response(new Uint8Array())],
      ['has an unknown format', () => new Response('<svg/>')],
    ])('continues without the image when it %s', async (_name, response) => {
      image = response;

      await process(item(poster));

      expect(sentTo(IMAGE_URL)).toHaveLength(1);
      expect(gatewayCall('announcement_image_text')).toBeUndefined();
      expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(
        /item 70 .*cause=(HTTP 404|HTTP 302|OversizedImage|EmptyImage|UnsupportedImage) type=\S+ bytes=(\d+|unknown)/,
      ));
      expect(state.records.has('70')).toBe(true);
    });

    it.each([
      ['a file that is not an image', { filename: 'plan.pdf', url: IMAGE_URL }],
      ['a file without a name', { url: IMAGE_URL }],
      ['a preview without a file URL', { filename: 'poster.png', preview: IMAGE_URL }],
      ['another host', { filename: 'poster.png', url: 'https://example.com/poster' }],
      ['plain HTTP', { filename: 'poster.png', url: 'http://www.knue.ac.kr/poster' }],
      ['an invalid URL', { filename: 'poster.png', url: 'poster' }],
    ])('does not request %s', async (_name, attachment) => {
      const ownRequests = [GATEWAY, EVENTS_URL, 'https://api.telegram.org/'];

      await process(item(attachment));

      expect(sent.filter(({ url }) => !ownRequests.some((own) => url.startsWith(own)))).toEqual([]);
      expect(state.records.has('70')).toBe(true);
    });

    it.each(['POSTER.JPG', 'poster.v2.webp', 'poster.bmp', 'png'])('requests a file named %s', async (filename) => {
      await process(item({ filename, url: IMAGE_URL }));
      expect(sentTo(IMAGE_URL)).toHaveLength(1);
    });

    it('redacts download errors before they reach the per-item log', async () => {
      image = () => { throw new TypeError('private download URL'); };

      await expect(process(item(poster))).rejects.toEqual(new Error(
        'Announcement image download failed cause=TypeError type=unknown bytes=unknown',
      ));
      expect(state.records.size).toBe(0);
    });

    it.each([408, 429, 503])('leaves the post retryable on status %i', async (status) => {
      image = () => new Response(null, { status });

      await expect(process(item(poster)))
        .rejects.toThrow(`Announcement image temporarily unavailable (${status})`);
      expect(sentTo(GATEWAY)).toEqual([]);
      expect(state.records.size).toBe(0);
    });

    it.each<[string, () => Response]>([
      ...[400, 413, 415, 422].map((status): [string, () => Response] =>
        [`HTTP ${status}`, () => new Response('private rejection detail', { status })]),
      ['refusal', () => Response.json({ choices: [{ message: { refusal: 'private refusal' } }] })],
      ['content_filter', () => Response.json({ choices: [{ message: {}, finish_reason: 'content_filter' }] })],
    ])('completes from title and body after rejected OCR (%s)', async (cause, response) => {
      ocr = response;

      await process({ ...item(poster), descriptionHtml: '<p>Workshop details</p>' });

      for (const name of ['announcement_summary', 'announcement_events']) {
        const body = gatewayCall(name)!.init.body as string;
        expect(body).toContain('제목: 행사');
        expect(body).toContain('Workshop details');
        expect(body).not.toContain('private');
      }
      expect(sentTo(EVENTS_URL).filter(({ init }) => init.method === 'POST')).toHaveLength(1);
      expect(state.records.has('70')).toBe(true);
      expect(vi.mocked(console.warn).mock.calls).toEqual([
        [`Skipping announcement image for item 70 cause=${cause} type=image/png bytes=8`],
      ]);
    });

    it.each<[string, () => Response]>([
      ['HTTP 408', () => new Response(null, { status: 408 })],
      ['HTTP 429', () => new Response(null, { status: 429 })],
      ['HTTP 503', () => new Response(null, { status: 503 })],
      ['TimeoutError', () => { throw new DOMException('gateway-token private prompt', 'TimeoutError'); }],
      ['SyntaxError', () => Response.json({ choices: [
        { finish_reason: 'stop', message: { content: 'private image text' } },
      ] })],
    ])('leaves the post retryable after OCR failure (%s)', async (cause, response) => {
      ocr = response;

      await expect(process(item(poster))).rejects.toEqual(new Error(
        `Announcement image extraction failed; retry the post cause=${cause} type=image/png bytes=8`,
      ));
      expect(sentTo(GATEWAY)).toHaveLength(1);
      expect(sentTo(EVENTS_URL)).toHaveLength(0);
      expect(state.records.size).toBe(0);
    });
  });

  const feed = { id: FEED_ID, url: 'https://www.knue.ac.kr/rssBbsNtt.do?bbsNo=28', label: '행사세미나' };
  const useServiceAccount = async () => {
    const { privateKey } = await crypto.subtle.generateKey(
      { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
      true, ['sign', 'verify'],
    );
    const der = Buffer.from(await crypto.subtle.exportKey('pkcs8', privateKey)).toString('base64');
    env.GOOGLE_SERVICE_ACCOUNT_JSON = JSON.stringify({
      client_email: 'test@example.test',
      private_key: `-----BEGIN PRIVATE KEY-----\n${der}\n-----END PRIVATE KEY-----`,
    });
  };

  const workshopFeed = () => new Response(`<rss><channel><item>
    <title>Workshop</title><link>https://example.test/?nttNo=70</link>
  </item></channel></rss>`);

  // Trace: AC-1, AC-2 — Telegram failures never reopen a completed plan.
  it('reports rejected and uncertain alerts, sends the next alert and never replays the post', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    image = workshopFeed;
    const original = answer;
    answer = (name, prompt) => name === 'announcement_events'
      ? { events: ['First', 'Second', 'Third'].map(title => ({ ...extracted, title })) }
      : original(name, prompt);
    const advance = vi.spyOn(state.store, 'updateMaxProcessedId');
    const alerts: string[] = [];
    telegram = () => {
      alerts.push(JSON.parse(sent.at(-1)!.init.body as string).text);
      if (alerts.length === 1) return Response.json({ ok: false, description: 'private rejection' });
      if (alerts.length === 2) throw new DOMException('private request', 'TimeoutError');
      return Response.json({ ok: true });
    };

    expect(await run(env, [feed])).toMatchObject({
      processed: 1, created: 3, itemFailed: 0, notifyFailed: 1, notifyUnknown: 1,
    });
    expect(console.log).toHaveBeenCalledWith(
      'Harvest summary created=3 processed=1 rss_failed=0 item_failed=0 notify_failed=1 notify_unknown=1 feed_failed=0 deferred=0 status=attention reasons=notify_failed,notify_unknown',
    );
    expect(console.error).toHaveBeenCalledWith('[Telegram] item=70 event=1 outcome=failed');
    expect(console.error).toHaveBeenCalledWith('[Telegram] item=70 event=2 outcome=unknown');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/private|https:|First|Second/);
    expect(state.records.has('70')).toBe(true);
    expect(state.plans.size).toBe(0);
    expect(advance).toHaveBeenCalledWith(FEED_ID, 70);

    expect(await run(env, [feed])).toMatchObject({ created: 0, notifyFailed: 0, notifyUnknown: 0 });
    expect(sentTo(EVENTS_URL).filter(({ init }) => init.method === 'POST')).toHaveLength(3);
    expect(alerts).toEqual(['First', 'Second', 'Third'].map(title => expect.stringContaining(title)));
  });

  it('reports a missed alert when completing a resumed plan exhausts the run budget', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    image = workshopFeed;
    insert = () => new Response(null, { status: 503 });
    await expect(process(item())).rejects.toThrow('Google Calendar create error 503');
    insert = (id) => Response.json({ id });
    const complete = state.store.completeItem;
    state.store.completeItem = async (...args) => {
      await complete(...args);
      vi.setSystemTime(NOW.getTime() + 8 * 60_000);
    };

    expect(await run(env, [feed])).toMatchObject({ created: 1, notifyFailed: 1, deferred: 0 });
    expect(sentTo('https://api.telegram.org/')).toHaveLength(0);
    expect(state.plans.size).toBe(0);
  });

  it.each([
    ['announcement_summary', 401], ['announcement_summary', 403],
    ['announcement_events', 401], ['announcement_events', 403],
    ['announcement_image_text', 401], ['announcement_image_text', 403],
  ] as const)('retries %s after HTTP %i without committing the post', async (stage, code) => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    const withImage = stage === 'announcement_image_text';
    const rss = `<rss><channel><item><title>Private announcement</title>
      <link>https://example.test/?nttNo=70</link>
      ${withImage ? `<filename1>poster.png</filename1><url1>${IMAGE_URL}</url1>` : ''}
    </item></channel></rss>`;
    image = () => sent.at(-1)?.url === feed.url ? new Response(rss) : new Response(new Uint8Array(PNG));
    const advance = vi.spyOn(state.store, 'updateMaxProcessedId');
    const count = vi.spyOn(state.store, 'recordItemFailure');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    denied = stage;
    status = code;

    expect(await run(env, [feed])).toMatchObject({ aiAuthFailed: 1, itemFailed: 0, created: 0 });
    expect(console.log).toHaveBeenCalledWith(
      'Harvest summary created=0 processed=0 rss_failed=0 item_failed=0 ai_auth_failed=1 feed_failed=0 deferred=0 status=attention reasons=ai_auth_failed',
    );
    const detail = withImage
      ? `Announcement image extraction failed; retry the post cause=HTTP ${code} type=image/png bytes=8`
      : `AI Gateway request failed (${code})`;
    expect(console.error).toHaveBeenCalledWith(`Failed to process item 70 (feed=bbs28) — ${detail}`);
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toMatch(/private|gateway-token|https:/i);
    expect(warn).not.toHaveBeenCalled();
    expect(count).not.toHaveBeenCalled();
    expect(advance).not.toHaveBeenCalled();
    expect(state.records.size).toBe(0);
    expect(state.plans.size).toBe(0);
    expect(sentTo(EVENTS_URL).filter(({ init }) => init.method === 'POST')).toHaveLength(0);

    denied = undefined;
    expect(await run(env, [feed])).toMatchObject({ created: 1, aiAuthFailed: 0 });
    expect(advance).toHaveBeenCalledWith(FEED_ID, 70);
    if (withImage) expect(sentTo(IMAGE_URL)).toHaveLength(2);
  });

  it('retries a transient OCR failure but never repeats a rejected image after completion', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    const rss = `<rss><channel><item><title>Workshop</title><description>Details</description>
      <link>https://example.test/?nttNo=70</link>
      <filename1>poster.png</filename1><url1>${IMAGE_URL}</url1>
    </item></channel></rss>`;
    image = () => sent.at(-1)?.url === feed.url ? new Response(rss) : new Response(new Uint8Array(PNG));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    ocr = () => new Response(null, { status: 429 });

    expect(await run(env, [feed])).toMatchObject({ itemFailed: 1, created: 0 });
    expect(console.error).toHaveBeenCalledWith(
      'Failed to process item 70 (feed=bbs28) — Announcement image extraction failed; retry the post cause=HTTP 429 type=image/png bytes=8',
    );
    ocr = () => new Response(null, { status: 400 });
    expect(await run(env, [feed])).toMatchObject({ itemFailed: 0, created: 1 });
    expect(await run(env, [feed])).toMatchObject({ itemFailed: 0, created: 0 });
    expect(sentTo(GATEWAY).filter(({ init }) => requestName(init) === 'announcement_image_text')).toHaveLength(2);
  });

  describe('a second post on the day of a listed event', () => {
    const postUrl = (id: string) =>
      `https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28&nttNo=${id}`;
    const listEvent = (day: string, summary: string, description: string) => {
      const start = `${day}T09:00:00+09:00`;
      const known = {
        id: 'first-post', summary, description,
        start: { dateTime: start }, end: { dateTime: `${day}T10:00:00+09:00` },
        extendedProperties: { private: { nttNo: '60', feedId: FEED_ID } },
      };
      lookup = (path) => {
        const timeMax = new URLSearchParams(path.split('?')[1]).get('timeMax')!;
        return Response.json({ items: Date.parse(start) < Date.parse(timeMax) ? [known] : [] });
      };
    };

    beforeEach(async () => {
      await useServiceAccount();
      image = () => new Response(`<rss><channel><item>
        <title>행사</title>
        <link><![CDATA[${postUrl('70')}]]></link>
        <pubDate>2026-04-16</pubDate>
        <description>본문</description>
      </item></channel></rss>`);
    });

    // Trace: AC-2
    it('still skips a similar title when the second summary fails', async () => {
      listEvent(extracted.startDate, 'Synthetic workshop 2026', 'Workshop details');
      answer = (name) => {
        if (name === 'announcement_summary') throw new Error('Gateway unavailable');
        return { events: [{ ...extracted, title: 'Synthetic workshop 2026!' }] };
      };

      expect(await run(env, [feed])).toMatchObject({ processed: 1, created: 0, itemFailed: 0 });
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
    });

    it.each([
      ['20 days away', '2026-05-06'],
      ['45 days away', '2026-05-31'],
    ])('is not added again under a similar title, %s', async (_label, day) => {
      listEvent(day, '교육연구 국제 학술 세미나 개최 안내', '');
      extracted = {
        ...extracted, title: '교육연구 국제 학술 세미나 개최 재안내', startDate: day, endDate: day,
      };

      expect(await run(env, [feed])).toMatchObject({ processed: 1, created: 0, itemFailed: 0 });

      expect(sentTo(EVENTS_URL).filter(({ init }) => init.method === 'POST')).toEqual([]);
      expect(state.records.get('70')?.eventId).toBe('duplicate-skip');
    });

    it.each([
      ['20 days away', '2026-05-06'],
      ['45 days away', '2026-05-31'],
    ])('with another title and a short summary is added, %s', async (_label, day) => {
      listEvent(day, '수학 특강', `강연\n\n관련 링크:\n- ${postUrl('60')}`);
      extracted = { ...extracted, title: '과학 특강', startDate: day, endDate: day };

      expect(await run(env, [feed])).toMatchObject({ processed: 1, created: 1, itemFailed: 0 });
    });

    it('with another title and the same summary is not added again', async () => {
      listEvent('2026-05-06', '수학 특강', `요약\n\n관련 링크:\n- ${postUrl('60')}`);
      extracted = { ...extracted, title: '봄 강연회', startDate: '2026-05-06', endDate: '2026-05-06' };

      expect(await run(env, [feed])).toMatchObject({ processed: 1, created: 0, itemFailed: 0 });
    });
  });

  it.each([
    // Trace: AC-1
    ['both summaries failing', '2026-05-06', null],
    ['short summaries', '2026-05-06', ['과학 특강', '수학 특강']],
    ['the same summary 45 days away', '2026-05-31', ['특별 강연', '특별 강연']],
  ])('adds two events at the same time from two posts in one run, with %s', async (_label, day, summaries) => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    insert = (_id, event) => Response.json(event);
    const posts = [['71', '과학 특강'], ['70', '수학 특강']];
    image = () => new Response(`<rss><channel>${posts.map(([id, title]) => `<item>
      <title>${title}</title>
      <link><![CDATA[https://www.knue.ac.kr/www/selectBbsNttView.do?key=809&bbsNo=28&nttNo=${id}]]></link>
      <pubDate>2026-04-16</pubDate>
      <description>본문</description>
    </item>`).join('')}</channel></rss>`);
    answer = (name, prompt) => {
      if (name === 'announcement_summary' && !summaries) throw new Error('Gateway unavailable');
      const index = prompt.includes('과학') ? 0 : 1;
      return name === 'announcement_summary'
        ? { summary: summaries?.[index], highlights: [], actionItems: [], links: [] }
        : { events: [{ ...extracted, title: posts[index][1], startDate: day, endDate: day }] };
    };

    expect(await run(env, [feed])).toMatchObject({ processed: 2, created: 2, itemFailed: 0 });
  });

  // Trace: AC-1
  it('does not exhaust the retry limit on repeated copies of a post in one feed', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    const entry = '<item><title>Workshop</title><link>https://example.test/?nttNo=70</link></item>';
    image = () => new Response(`<rss><channel>${entry.repeat(3)}</channel></rss>`);
    let failures = 0;
    state.store.getItemFailureCount = async () => failures;
    state.store.recordItemFailure = async () => ++failures;
    const valid = answer;
    answer = () => ({});

    const first = await run(env, [feed]);
    answer = valid;
    const second = await run(env, [feed]);

    expect(second.created).toBe(1);
    expect(first.itemFailed).toBe(1);
    expect(failures).toBe(1);
    expect(second.processed).toBe(1);
  });

  it('holds the watermark when a resumed plan succeeds but the feed returns a maintenance page', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    insert = () => new Response(null, { status: 503 });
    await expect(process(item())).rejects.toThrow('Google Calendar create error 503');

    insert = (id) => Response.json({ id });
    image = () => new Response('<html><body>Maintenance</body></html>');
    const advance = vi.spyOn(state.store, 'updateMaxProcessedId');

    const stats = await run(env, [feed]);

    expect(stats).toMatchObject({ created: 1, processed: 1, rssFailed: 1 });
    expect(advance).not.toHaveBeenCalled();
  });

  it('requests the feed as the harvester and reports a failed one', async () => {
    await useServiceAccount();
    lookup = () => Response.json({ items: [] });
    image = () => new Response(null, { status: 503 });

    expect(await run(env, [feed])).toMatchObject({ rssFailed: 1, processed: 0 });

    const [{ init }] = sentTo(feed.url);
    expect(init.headers).toEqual({ 'User-Agent': 'knue-event-harvester/1.0' });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init).not.toHaveProperty('redirect');
    expect(console.error).toHaveBeenCalledWith(
      `Failed to read RSS for feed ${FEED_ID} — RSS fetch failed: 503`,
    );
  });
});
