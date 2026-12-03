import type { DataSource, EntityManager } from 'typeorm';

export type IsolationLevel = 'READ COMMITTED' | 'REPEATABLE READ' | 'SERIALIZABLE';

/**
 * Run work in one transaction.
 *
 * Use-cases that change state take an `EntityManager` so that the audit entry
 * and the outbox event commit with the change or not at all. A use-case that
 * writes state outside the caller's transaction is a bug.
 */
export async function runInTransaction<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
  isolation: IsolationLevel = 'READ COMMITTED',
): Promise<T> {
  return dataSource.transaction(isolation, work);
}

/**
 * Retry a transaction that the engine aborted because it could not be
 * serialised. Only `40001` and `40P01` are retried: those mean "try again",
 * everything else means "do not".
 *
 * Needed by the booking path, where `SERIALIZABLE` is the mechanism that stops
 * two holds claiming the same night.
 */
export async function runSerializableWithRetry<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
  maxAttempts = 3,
): Promise<T> {
  return runWithConflictRetry(dataSource, work, { isolation: 'SERIALIZABLE', maxAttempts });
}

/**
 * The same retry at any isolation. Under `READ COMMITTED` the engine still
 * aborts one of two transactions that wait on each other, which happens when
 * both insert clashing rows into an exclusion constraint at the same instant:
 * each finds the other's uncommitted row and waits for it. The one aborted
 * runs again and meets the winner's row, committed or gone.
 *
 * The whole transaction runs again, so its effects must all live inside it:
 * rows, audit entries, outbox events and `pg_notify`, never a call out.
 */
export async function runWithConflictRetry<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
  options: { readonly isolation?: IsolationLevel; readonly maxAttempts?: number } = {},
): Promise<T> {
  const isolation = options.isolation ?? 'READ COMMITTED';
  const maxAttempts = options.maxAttempts ?? 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await dataSource.transaction(isolation, work);
    } catch (error) {
      lastError = error;
      if (!isRetryableConflict(error) || attempt === maxAttempts) {
        throw error;
      }
      // Jittered backoff, so two colliding requests do not collide again.
      await sleep(Math.floor(Math.random() * 20) + attempt * 10);
    }
  }

  throw lastError;
}

export function isRetryableConflict(error: unknown): boolean {
  const code = (error as { driverError?: { code?: string }; code?: string } | null)?.driverError
    ?.code;
  return code === '40001' || code === '40P01';
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
