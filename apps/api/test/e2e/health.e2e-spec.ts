import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_BASE_PATH, Header, HealthStatus } from '@officialjwise/property-booking-contracts';
import request from 'supertest';
import { createApp } from '../../src/bootstrap/create-app';

describe('health endpoints (e2e)', () => {
  let app: NestExpressApplication;

  beforeAll(async () => {
    ({ app } = await createApp());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  describe('GET /health/live', () => {
    it('answers 200 while the process is up', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`).expect(200);

      expect(response.body).toEqual({
        status: HealthStatus.Ok,
        uptimeSeconds: expect.any(Number),
      });
    });

    it('does not depend on the database, so a slow query cannot cause a restart', async () => {
      // Two calls in quick succession, both fast and both 200.
      const started = Date.now();
      await http().get(`${API_BASE_PATH}/health/live`).expect(200);
      await http().get(`${API_BASE_PATH}/health/live`).expect(200);

      expect(Date.now() - started).toBeLessThan(1_000);
    });
  });

  describe('GET /health/ready', () => {
    it('reports every dependency it checked', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/ready`).expect(200);

      const names = (response.body.dependencies as Array<{ name: string }>).map((d) => d.name);
      expect(names).toEqual(expect.arrayContaining(['postgres', 'redis']));
      expect(response.body.status).toBe(HealthStatus.Ok);
      expect(response.body.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it('never leaks a connection string or credential in the detail', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/ready`);
      const serialised = JSON.stringify(response.body);

      expect(serialised).not.toMatch(/postgresql:\/\//);
      expect(serialised).not.toMatch(/redis:\/\//);
      expect(serialised).not.toMatch(/password|secret/i);
    });
  });

  describe('GET /health/info', () => {
    it('says what is deployed', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/info`).expect(200);

      expect(response.body).toMatchObject({
        name: 'property-booking-backend',
        apiVersion: 'v1',
        environment: 'test',
      });
      expect(response.body.version).toMatch(/^\d+\.\d+\.\d+$/);
    });
  });

  describe('response headers', () => {
    it('assigns a correlation id when the caller did not send one', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`).expect(200);

      expect(response.headers[Header.CorrelationId]).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      );
    });

    it('echoes a correlation id the caller did send', async () => {
      const response = await http()
        .get(`${API_BASE_PATH}/health/live`)
        .set(Header.CorrelationId, 'trace-abcdef123456')
        .expect(200);

      expect(response.headers[Header.CorrelationId]).toBe('trace-abcdef123456');
    });

    it.each([
      ['spaces', 'bad id with spaces'],
      ['too short', 'abc'],
      ['too long', 'a'.repeat(200)],
      ['punctuation used in log formats', 'id";level=fatal'],
    ])('replaces a correlation id containing %s', async (_label, candidate) => {
      // Echoing arbitrary client input into logs and response headers is a
      // log-injection path, so an inbound id is only trusted if it looks like
      // one. Control characters are not tested here because Node's own header
      // validation rejects them before the request is sent at all.
      const response = await http()
        .get(`${API_BASE_PATH}/health/live`)
        .set(Header.CorrelationId, candidate)
        .expect(200);

      const echoed = response.headers[Header.CorrelationId];
      expect(echoed).not.toBe(candidate);
      expect(echoed).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    });

    it('reports the API version', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`).expect(200);

      expect(response.headers[Header.ApiVersion]).toBe('v1');
    });

    it('does not advertise the server framework', async () => {
      const response = await http().get(`${API_BASE_PATH}/health/live`).expect(200);

      expect(response.headers['x-powered-by']).toBeUndefined();
    });
  });
});
