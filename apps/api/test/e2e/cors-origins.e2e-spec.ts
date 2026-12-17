import type { NestExpressApplication } from '@nestjs/platform-express';
import { API_BASE_PATH } from '@officialjwise/property-booking-contracts';
import request from 'supertest';
import { createApp } from '../../src/bootstrap/create-app';

/**
 * CORS through the real app, as a browser meets it: an exact origin and a
 * preview pattern from `CORS_ORIGINS` are allowed, with credentials, and
 * anything else gets no allow header, which the browser treats as refusal.
 */
describe('CORS origins (e2e)', () => {
  let app: NestExpressApplication;
  const before = process.env.CORS_ORIGINS;

  beforeAll(async () => {
    process.env.CORS_ORIGINS = 'https://app.example.com,https://abode-*-acme.vercel.app';
    ({ app } = await createApp());
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    process.env.CORS_ORIGINS = before;
  });

  function preflight(origin: string) {
    return request(app.getHttpServer())
      .options(`${API_BASE_PATH}/health/live`)
      .set('Origin', origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,idempotency-key');
  }

  it.each(['https://app.example.com', 'https://abode-git-feature-acme.vercel.app'])(
    'allows %s, with credentials',
    async (origin) => {
      const response = await preflight(origin);

      expect(response.status).toBe(204);
      expect(response.headers['access-control-allow-origin']).toBe(origin);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
    },
  );

  it.each([
    'https://abode-git-feature-other.vercel.app',
    'https://abode-x.evil-acme.vercel.app',
    'https://attacker.example',
  ])('gives %s no allow header', async (origin) => {
    const response = await preflight(origin);

    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('allows a matching preview on a real request too, not only the preflight', async () => {
    const response = await request(app.getHttpServer())
      .get(`${API_BASE_PATH}/health/live`)
      .set('Origin', 'https://abode-a1b2c3d4e-acme.vercel.app');

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBe(
      'https://abode-a1b2c3d4e-acme.vercel.app',
    );
  });
});
