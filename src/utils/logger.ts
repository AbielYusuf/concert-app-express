export type LogLevel = 'info' | 'warn' | 'error';
export type LogSink = (line: string) => void;

export interface Logger {
  info(message: string, context?: Record<string, unknown>): void;
  warn(message: string, context?: Record<string, unknown>): void;
  error(message: string, context?: Record<string, unknown>): void;
}

const sensitiveKeys = new Set([
  'password', 'passwordhash', 'authorization', 'cookie', 'token', 'accesstoken', 'jwt', 'secret',
  'databaseurl', 'dsn', 'proof', 'proofpath', 'originalname', 'providerqrdata', 'ticketcode',
  'email', 'name', 'customername', 'rejectionreason', 'bankname', 'bankaccountholder', 'bankaccountnumber', 'accountholder', 'accountnumber',
]);

function redactText(value: string): string {
  return value
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]')
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, '[REDACTED]')
    .replace(/(mysql:\/\/)[^:@/\s]+:[^@/\s]+@/gi, '$1[REDACTED]@');
}

function redact(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === 'string') return redactText(value);
  if (typeof value === 'bigint') return value.toString();
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Error) {
    const coded = value as Error & { code?: unknown };
    return { name: value.name, ...(coded.code === undefined ? {} : { code: coded.code }) };
  }
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return '[Circular]';
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => redact(item, seen));
  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const normalized = key.replaceAll('_', '').toLowerCase();
    output[key] = sensitiveKeys.has(normalized) ? '[REDACTED]' : redact(item, seen);
  }
  return output;
}

const defaultSink: LogSink = process.env.NODE_ENV === 'test' ? () => undefined : (line) => { process.stdout.write(`${line}\n`); };

export function createLogger(sink: LogSink = defaultSink): Logger {
  const write = (level: LogLevel, message: string, context: Record<string, unknown> = {}) => {
    sink(JSON.stringify({ timestamp: new Date().toISOString(), level, message, ...redact(context) as Record<string, unknown> }));
  };
  return {
    info: (message, context) => write('info', message, context),
    warn: (message, context) => write('warn', message, context),
    error: (message, context) => write('error', message, context),
  };
}

export const logger = createLogger();
