import type { DataSource } from 'typeorm';

/**
 * Fixed identifiers, so a developer can paste one into a request and a test
 * can assert on it. Accounts are in `seed-accounts.ts`; organizations,
 * properties and listings are built through the API in `world.seed.ts`.
 */
export const SEED_IDS = {
  correlation: '00000000-0000-4000-8000-000000000001',
  systemActor: '00000000-0000-4000-8000-000000000002',
} as const;

export async function seedPlatform(dataSource: DataSource): Promise<string> {
  const counts: string[] = [];

  await dataSource.transaction(async (manager) => {
    // The seed is re-runnable. Anything it creates is removed first, and only
    // rows it owns are touched.
    await manager.query(`DELETE FROM outbox_events WHERE aggregate_type = 'seed'`);

    await manager.query(
      `INSERT INTO outbox_events (aggregate_type, aggregate_id, event_type, payload, correlation_id, status, delivered_at)
       VALUES ('seed', $1, 'seed.completed', $2::jsonb, $3, 'delivered', now())`,
      [
        SEED_IDS.systemActor,
        JSON.stringify({ note: 'synthetic seed marker' }),
        SEED_IDS.correlation,
      ],
    );
    counts.push('1 outbox marker');
  });

  return counts.join(', ');
}
