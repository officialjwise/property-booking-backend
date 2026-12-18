import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { AppError } from '../errors/app-error';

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
 * What a request is told when every attempt lost to a concurrent one, where
 * its path names nothing more precise. It is what the HTTP filter already
 * answered for a raw `40001` or `40P01`, so a path that names no refusal
 * answers a client exactly as before; a use-case's caller, a job or an
 * outbox handler now gets it too, instead of the driver's error.
 */
export function lostToConcurrentRequests(): AppError {
  return new AppError(ErrorCode.CONFLICT, 'The request conflicted with another. Retry it.');
}

export interface ConflictRetryOptions {
  readonly maxAttempts?: number;
  /**
   * The path's own refusal, thrown when every attempt was aborted with
   * `40001` or `40P01`: `UNIT_UNAVAILABLE` where a transaction claims nights,
   * `ATTENDEE_UNAVAILABLE` where it writes a calendar. Never thrown for any
   * other error, which keeps its own path. Defaults to
   * `lostToConcurrentRequests`.
   */
  readonly refusal?: () => Error;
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
  options: ConflictRetryOptions = {},
): Promise<T> {
  return runWithConflictRetry(dataSource, work, { ...options, isolation: 'SERIALIZABLE' });
}

/**
 * The same retry at any isolation. Under `READ COMMITTED` the engine still
 * aborts one of two transactions that wait on each other, which happens when
 * both insert clashing rows into an exclusion constraint at the same instant:
 * each finds the other's uncommitted row and waits for it. The one aborted
 * runs again and meets the winner's row, committed or gone.
 *
 * When the last attempt is aborted too, the caller gets the path's refusal
 * (`options.refusal`), never the driver's error: no `40001` or `40P01`, and
 * no statement, leaves this function. Any other error leaves it unchanged,
 * on the attempt that raised it.
 *
 * The whole transaction runs again, so its effects must all live inside it:
 * rows, audit entries, outbox events and `pg_notify`, never a call out.
 */
export async function runWithConflictRetry<T>(
  dataSource: DataSource,
  work: (manager: EntityManager) => Promise<T>,
  options: ConflictRetryOptions & { readonly isolation?: IsolationLevel } = {},
): Promise<T> {
  const isolation = options.isolation ?? 'READ COMMITTED';
  const maxAttempts = options.maxAttempts ?? 3;

  for (let attempt = 1; ; attempt += 1) {
    try {
      return await dataSource.transaction(isolation, work);
    } catch (error) {
      if (!isRetryableConflict(error)) {
        throw error;
      }
      if (attempt >= maxAttempts) {
        throw (options.refusal ?? lostToConcurrentRequests)();
      }
      // Jittered backoff, so two colliding requests do not collide again.
      await sleep(Math.floor(Math.random() * 20) + attempt * 10);
    }
  }
}

/**
 * For a retry loop of its own, which also retries a constraint a concurrent
 * write tripped: on its last attempt, a `40001` or `40P01` becomes the
 * refusal, and anything else is returned to be thrown as it was.
 */
export function refusingLostConflict(
  error: unknown,
  refusal: () => Error = lostToConcurrentRequests,
): unknown {
  return isRetryableConflict(error) ? refusal() : error;
}

export function isRetryableConflict(error: unknown): boolean {
  const code = (error as { driverError?: { code?: string }; code?: string } | null)?.driverError
    ?.code;
  return code === '40001' || code === '40P01';
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
