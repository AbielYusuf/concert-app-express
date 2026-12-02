const units: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  ms: 1,
  s: 1000,
  m: 60_000,
  h: 3_600_000,
};
const maxDurationMs = 3_153_600_000_000;
const segment = /(\d+(?:\.\d+)?)(ns|us|µs|ms|s|m|h)/y;

export function parseDurationMs(value: string): number {
  let index = 0;
  let total = 0;
  while (index < value.length) {
    segment.lastIndex = index;
    const match = segment.exec(value);
    if (match === null) throw new Error('invalid duration');
    const amount = Number(match[1]);
    const unit = units[match[2] ?? ''];
    if (!Number.isFinite(amount) || unit === undefined) throw new Error('invalid duration');
    total += amount * unit;
    if (!Number.isFinite(total) || total <= 0 || total > maxDurationMs) throw new Error('duration is out of range');
    index = segment.lastIndex;
  }
  const milliseconds = Math.floor(total);
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 1 || milliseconds > maxDurationMs) throw new Error('duration is out of range');
  return milliseconds;
}

export function parseDurationSeconds(value: string): number {
  const seconds = Math.floor(parseDurationMs(value) / 1000);
  if (seconds < 1) throw new Error('duration must be at least one second');
  return seconds;
}

export function isValidDurationMs(value: string): boolean {
  try {
    parseDurationMs(value);
    return true;
  } catch {
    return false;
  }
}

export function isValidDurationSeconds(value: string): boolean {
  try {
    parseDurationSeconds(value);
    return true;
  } catch {
    return false;
  }
}
