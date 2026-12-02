import { describe, expect, it } from 'vitest';
import { isValidDurationMs, isValidDurationSeconds, parseDurationMs, parseDurationSeconds } from '../src/utils/duration.js';

describe('Go-style duration parsing', () => {
  it('parses compound durations consistently for validation and startup', () => {
    expect(parseDurationMs('1h30m')).toBe(5_400_000);
    expect(parseDurationSeconds('1h30m')).toBe(5400);
    expect(parseDurationMs('2500ms')).toBe(2500);
    expect(parseDurationMs('1.5s')).toBe(1500);
  });

  it('rejects empty, zero, negative, malformed, and out-of-range values', () => {
    for (const value of ['', '0s', '-1s', '24', '1h-30m', '999999999999999999999h']) {
      expect(isValidDurationMs(value)).toBe(false);
      expect(() => parseDurationMs(value)).toThrow();
    }
  });

  it('requires JWT durations to resolve to at least one whole second', () => {
    expect(isValidDurationSeconds('500ms')).toBe(false);
    expect(isValidDurationSeconds('1500ms')).toBe(true);
    expect(parseDurationSeconds('1500ms')).toBe(1);
  });
});
