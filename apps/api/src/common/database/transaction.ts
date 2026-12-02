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
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await dataSource.transaction('SERIALIZABLE', work);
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
