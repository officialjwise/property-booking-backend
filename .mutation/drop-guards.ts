// THROWAWAY: a mutation run's global setup. Never committed.
// Runs after the real global setup, drops the guards PMTP_MUTATION_SQL names
// in every database the run created, and records the guards left in each.
import { appendFileSync } from 'node:fs';
import { Client } from 'pg';

const GUARDS = `SELECT current_database() AS db,
  (SELECT count(*)::int FROM pg_trigger WHERE tgname = 'inventory_allocations_guarded') AS trigger,
  (SELECT count(*)::int FROM pg_constraint WHERE conname = 'inventory_allocations_no_overlap') AS allocations_excl,
  (SELECT count(*)::int FROM pg_constraint WHERE conname = 'bookings_no_overlap_excl') AS bookings_excl`;

export default async function dropGuards(project: { config: { maxWorkers: number; env?: Record<string, string> } }): Promise<void> {
  const statements = (process.env.PMTP_MUTATION_SQL ?? '').split(';;').map((s) => s.trim()).filter(Boolean);
  const log = process.env.PMTP_MUTATION_LOG!;
  const base = new URL(process.env.DATABASE_URL!);
  const urls: string[] = [];
  if (project.config.env?.PMTP_TEST_WORKER_DATABASES === 'true') {
    const name = base.pathname.replace(/^\//, '').replace(/_test$/, '');
    for (let worker = 1; worker <= project.config.maxWorkers; worker += 1) {
      const url = new URL(base.toString());
      url.pathname = `/${name}_w${worker}_test`;
      urls.push(url.toString());
    }
  } else {
    urls.push(base.toString());
  }
  for (const url of urls) {
    const client = new Client({ connectionString: url });
    await client.connect();
    for (const statement of statements) await client.query(statement);
    const { rows } = await client.query(GUARDS);
    appendFileSync(log, `${JSON.stringify(rows[0])}\n`);
    await client.end();
  }
}
