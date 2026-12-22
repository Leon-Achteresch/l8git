import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

import { relativeTime } from '~/components/shared/format';
import { getNow, NOW_INTERVAL_MS, subscribeNow } from '~/components/shared/use-now';

const START = Date.UTC(2026, 0, 1, 12);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(START);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('shared clock', () => {
  test('uses one timer for all subscribers and stops it with the last one', () => {
    const stops = Array.from({ length: 50 }, () => subscribeNow(() => undefined));
    expect(vi.getTimerCount()).toBe(1);
    for (const stop of stops.slice(1)) {
      stop();
    }
    expect(vi.getTimerCount()).toBe(1);
    stops[0]();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('advances relative times on every tick and stays stable in between', () => {
    const committed = START - 5 * NOW_INTERVAL_MS;
    const seen: string[] = [];
    const stop = subscribeNow(() => seen.push(relativeTime(committed, getNow())));
    expect(relativeTime(committed, getNow())).toBe('5m ago');

    const before = getNow();
    vi.advanceTimersByTime(NOW_INTERVAL_MS - 1);
    expect(getNow()).toBe(before);
    expect(seen).toEqual([]);

    vi.advanceTimersByTime(1 + NOW_INTERVAL_MS);
    expect(seen).toEqual(['6m ago', '7m ago']);
    stop();
  });

  test('catches up on the first read after a pause without subscribers', () => {
    vi.setSystemTime(START + 3 * 3_600_000);
    expect(getNow()).toBe(START + 3 * 3_600_000);
  });

  test('labels a value newer than the last tick as just now', () => {
    expect(relativeTime(START + NOW_INTERVAL_MS - 1000, START)).toBe('just now');
    expect(relativeTime(START + 10 * NOW_INTERVAL_MS, START)).toBe('soon');
  });
});
