import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * RATE-022, and the phase 6 prompt's "do not use a Redis lock for
 * inventory": Redis is never the source of truth for money or inventory.
 * PostgreSQL decides every night and every amount, by constraint, so the
 * modules that keep them never reach Redis at all. An inspection, recorded:
 * every source file of the rates and bookings modules is read here.
 */
const MODULES = resolve(__dirname, '../../src/modules');
const INVENTORY_AND_MONEY = ['rates', 'bookings'];

/** Any way into Redis: the client library, the app's provider, or a cache or lock built on it. */
const REDIS_ACCESS =
  /from\s+'(?:ioredis|redis|@\/infrastructure\/redis[^']*|[^']*redis[^']*|cache-manager|@nestjs\/cache-manager|redlock)'|REDIS_CLIENT|@InjectRedis|\bRedlock\b/;

function sources(): Array<{ readonly file: string; readonly text: string }> {
  return INVENTORY_AND_MONEY.flatMap((module) => {
    const root = resolve(MODULES, module);
    return readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((file) => file.endsWith('.ts'))
      .map((file) => ({
        file: `src/modules/${module}/${file}`,
        text: readFileSync(resolve(root, file), 'utf8'),
      }));
  });
}

describe('Redis is never the source of truth for inventory or money (RATE-022)', () => {
  it.each([
    ["import { Redis } from 'ioredis';", true],
    ["import { REDIS_CLIENT } from '@/infrastructure/redis/redis.module';", true],
    ['@Inject(REDIS_CLIENT) private readonly redis: Redis', true],
    ["import Redlock from 'redlock';", true],
    ["import { DataSource } from 'typeorm';", false],
    ['// under serialization, by allocating (RATE-021). Never Redis (RATE-022).', false],
  ])('recognises "%s" as reaching Redis: %s', (line, matches) => {
    expect(REDIS_ACCESS.test(line)).toBe(matches);
  });

  it('reads the modules it is meant to police', () => {
    const files = sources().map(({ file }) => file);
    expect(files).toEqual(
      expect.arrayContaining([
        'src/modules/rates/application/availability.use-cases.ts',
        'src/modules/bookings/application/quote-hold.use-cases.ts',
        'src/modules/bookings/application/payment.use-cases.ts',
      ]),
    );
  });

  it('finds no way into Redis in the rates or bookings modules', () => {
    const offending = sources()
      .filter(({ text }) => REDIS_ACCESS.test(text))
      .map(({ file, text }) => `${file}: ${REDIS_ACCESS.exec(text)?.[0] ?? ''}`);
    expect(offending).toEqual([]);
  });
});
