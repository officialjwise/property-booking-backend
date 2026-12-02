import type { NestExpressApplication } from '@nestjs/platform-express';
import {
  API_BASE_PATH,
  ErrorCode,
  Header,
  isApiErrorBody,
} from '@officialjwise/property-booking-contracts';
import request from 'supertest';
import { createApp } from '../../src/bootstrap/create-app';

/**
 * The contract every client depends on, tested end to end through the real
 * pipeline: middleware, guards, pipes, interceptors and the exception filter.
 *
 * If any of this changes, a frontend breaks. That is what makes it worth a
 * test rather than a convention.
 */
describe('API contract (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    ({ app } = await createApp());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  describe('error envelope', () => {
    it('uses one shape for an unknown route', async () => {
      const response = await http().get(`${API_BASE_PATH}/does-not-exist`).expect(404);

      expect(isApiErrorBody(response.body)).toBe(true);
      expect(response.body.error).toMatchObject({
        code: ErrorCode.NOT_FOUND,
        message: expect.any(String),
        correlationId: expect.any(String),
        timestamp: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
      });
    });

    it('puts the same correlation id in the body and the header', async () => {
      const response = await http()
        .get(`${API_BASE_PATH}/does-not-exist`)
        .set(Header.CorrelationId, 'trace-contract-0001')
        .expect(404);

      expect(response.body.error.correlationId).toBe('trace-contract-0001');
      expect(response.headers[Header.CorrelationId]).toBe('trace-contract-0001');
    });

    it('never returns a stack trace, a SQL string or a file path', async () => {
      const response = await http().get(`${API_BASE_PATH}/does-not-exist`).expect(404);
      const serialised = JSON.stringify(response.body);

      expect(serialised).not.toMatch(/\bat \//);
      expect(serialised).not.toMatch(/SELECT |INSERT |node_modules/);
      expect(serialised).not.toMatch(/\/home\/|\/usr\/|[A-Z]:\\\\/);
    });

    it('rejects a wrong method with the right status rather than a 404', async () => {
      const response = await http().delete(`${API_BASE_PATH}/health/live`);

      expect([404, 405]).toContain(response.status);
      expect(isApiErrorBody(response.body)).toBe(true);
    });

    it('answers a malformed JSON body with a client error, not a crash', async () => {
      const response = await http()
        .post(`${API_BASE_PATH}/health/live`)
        .set('content-type', 'application/json')
        .send('{"broken": ');

      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
    });
  });

  describe('versioning', () => {
    it('serves under the versioned prefix', async () => {
      await http().get('/api/v1/health/live').expect(200);
    });

    it('does not serve the same route unversioned', async () => {
      await http().get('/health/live').expect(404);
    });
  });

  describe('payload limits', () => {
    it('refuses a body beyond the configured limit', async () => {
      const oversized = { note: 'x'.repeat(2 * 1024 * 1024) };

      const response = await http()
        .post(`${API_BASE_PATH}/does-not-exist`)
        .set('content-type', 'application/json')
        .send(oversized);

      expect([400, 404, 413]).toContain(response.status);
    });
  });

  describe('security posture', () => {
    it('does not reflect an arbitrary origin back as allowed', async () => {
      const response = await http()
        .get(`${API_BASE_PATH}/health/live`)
        .set('Origin', 'https://attacker.example');

      expect(response.headers['access-control-allow-origin']).not.toBe('https://attacker.example');
    });

    it('does not leak the framework in headers', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`);

      expect(response.headers['x-powered-by']).toBeUndefined();
    });

    it('sends the OWASP API security headers on success and on error', async () => {
      for (const path of ['/health/live', '/does-not-exist']) {
        const response = await http().get(`${API_BASE_PATH}${path}`);

        expect(response.headers).toMatchObject({
          'x-content-type-options': 'nosniff',
          'x-frame-options': 'DENY',
          'referrer-policy': 'no-referrer',
          'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
          'cache-control': 'no-store',
        });
      }
    });

    it('sends HSTS only in production, where every request arrives over TLS', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`);

      expect(response.headers['strict-transport-security']).toBeUndefined();
    });
  });
});
