import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/utils/logger.js';
import { createRequestContext } from '../src/middleware/request-context.js';

describe('structured redacted logging', () => {
  it('redacts credentials, authorization, PII, proof data, and raw error messages', () => {
    const lines: string[] = [];
    const log = createLogger((line) => lines.push(line));
    const error = Object.assign(new Error('password=do-not-log'), { code: 'P2002' });
    log.error('test_event', {
      request_id: 'request-1234',
      password: 'do-not-log',
      Authorization: 'Bearer do-not-log',
      email: 'person@example.com',
      proofPath: 'storage/private.png',
      bankAccountNumber: 'bank-account-secret',
      bankAccountHolder: 'account-holder-secret',
      nested: { token: 'jwt-value', safe: 'visible' },
      databaseUrl: 'mysql://user:do-not-log@127.0.0.1:3309/concert_express_test',
      error,
    });
    const record = JSON.parse(lines[0]!);
    expect(record).toMatchObject({ level: 'error', message: 'test_event', request_id: 'request-1234', nested: { safe: 'visible' }, error: { code: 'P2002' } });
    const output = lines.join('');
    for (const secret of ['do-not-log', 'person@example.com', 'storage/private.png', 'jwt-value', 'bank-account-secret', 'account-holder-secret']) expect(output).not.toContain(secret);
  });

  it('adds or validates request IDs and logs correlated completion without query/body data', async () => {
    const lines: string[] = [];
    const log = createLogger((line) => lines.push(line));
    const app = express();
    app.use(createRequestContext(log));
    app.get('/api/v1/test/:id', (req, res) => res.json({ success: true }));
    const supplied = await request(app).get('/api/v1/test/1?token=secret').set('X-Request-ID', 'request-valid-1234');
    expect(supplied.headers['x-request-id']).toBe('request-valid-1234');
    const generated = await request(app).get('/api/v1/test/1').set('X-Request-ID', 'bad id with spaces');
    expect(generated.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    const completion = lines.map((line) => JSON.parse(line)).find((record) => record.message === 'http_request');
    expect(completion).toMatchObject({ request_id: 'request-valid-1234', method: 'GET', route: '/api/v1/test/:id', status_code: 200 });
    expect(lines.join('')).not.toContain('secret');
  });
});
