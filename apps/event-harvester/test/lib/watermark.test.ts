import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { isCovered, WatermarkTracker } from '../../src/lib/watermark.js';

describe('WatermarkTracker', () => {
  let warn: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { name: 'nothing was read', handled: [], retry: [], expected: null, warns: false },
    { name: 'everything was handled', handled: ['12', '10'], retry: [], expected: 12, warns: false },
    { name: 'the retry is newer than every handled item', handled: ['10'], retry: ['12'], expected: 10, warns: false },
    { name: 'the retry is older than a handled item', handled: ['12'], retry: ['11', '9'], expected: 8, warns: true },
    { name: 'the retry leaves no positive id', handled: ['2'], retry: ['1'], expected: null, warns: true },
    { name: 'ids are not numeric', handled: ['abc'], retry: ['xyz'], expected: null, warns: false },
    { name: 'a handled id only starts with digits', handled: ['10', '99abc'], retry: [], expected: 10, warns: false },
    { name: 'a retried id only starts with digits', handled: ['10'], retry: ['5-uuid'], expected: null, warns: true },
  ])('resolves $expected when $name', ({ handled, retry, expected, warns }) => {
    const tracker = new WatermarkTracker();
    handled.forEach((id) => tracker.handled(id));
    retry.forEach((id) => tracker.retry(id));

    expect(tracker.resolve('bbs28')).toBe(expected);
    expect(warn).toHaveBeenCalledTimes(warns ? 1 : 0);
  });

  it('advances past a saved plan without a numeric id', () => {
    const tracker = new WatermarkTracker();
    tracker.handled('12');
    tracker.retrySavedPlan('abc');

    expect(tracker.resolve('bbs28')).toBe(12);
    expect(warn).not.toHaveBeenCalled();
  });

  it('still reports a held watermark when the run stopped early', () => {
    const tracker = new WatermarkTracker();
    tracker.handled('12');
    tracker.retry('11');
    tracker.stopEarly();

    expect(tracker.resolve('bbs28')).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('isCovered', () => {
  it.each([
    ['100', true],
    ['101', false],
    ['abc', false],
    ['99abc', false],
    ['9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d', false],
    [' 99', false],
    ['-1', false],
    ['', false],
  ])('compares %s with a watermark of 100', (id, expected) => {
    expect(isCovered(id, 100)).toBe(expected);
  });
});
