import { ErrorCode } from '@officialjwise/property-booking-contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { AppError } from '../errors/app-error';
import {
  refusingLostConflict,
  runSerializableWithRetry,
  runWithConflictRetry,
  type IsolationLevel,
} from './transaction';

function failure(code: string): Error {
  return Object.assign(new Error(`driver error ${code}`), { driverError: { code } });
}

/** A data source whose transactions fail with the given codes, in order, and then succeed. */
function failingWith(codes: string[]): { dataSource: DataSource; isolations: IsolationLevel[] } {
  const isolations: IsolationLevel[] = [];
  const remaining = [...codes];
  const dataSource = {
    transaction: async (
      isolation: IsolationLevel,
      work: (manager: EntityManager) => Promise<unknown>,
    ) => {
      isolations.push(isolation);
      const code = remaining.shift();
      if (code !== undefined) {
        throw failure(code);
      }
      return work({} as EntityManager);
    },
  } as unknown as DataSource;
  return { dataSource, isolations };
}

describe('retrying a transaction the engine aborted', () => {
  it('runs again after a deadlock or a serialization failure, at the isolation asked for', async () => {
    const { dataSource, isolations } = failingWith(['40P01', '40001']);
    await expect(runWithConflictRetry(dataSource, () => Promise.resolve('done'))).resolves.toBe(
      'done',
    );
    expect(isolations).toEqual(['READ COMMITTED', 'READ COMMITTED', 'READ COMMITTED']);
  });

  it('never retries anything else: a clash the constraint refused is an answer, not a race', async () => {
    const { dataSource, isolations } = failingWith(['23P01']);
    await expect(runWithConflictRetry(dataSource, () => Promise.resolve('done'))).rejects.toThrow(
      '23P01',
    );
    expect(isolations).toHaveLength(1);
  });

  it('gives up after the attempts allowed with the path’s refusal, never the engine’s error', async () => {
    const { dataSource, isolations } = failingWith(['40P01', '40001', '40P01']);
    const refusal = () => new AppError(ErrorCode.UNIT_UNAVAILABLE, 'taken');
    const outcome = runWithConflictRetry(dataSource, () => Promise.resolve('done'), {
      maxAttempts: 3,
      refusal,
    });
    await expect(outcome).rejects.toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });
    await expect(outcome).rejects.not.toHaveProperty('driverError');
    expect(isolations).toHaveLength(3);
  });

  it('refuses with a typed conflict when the path names no refusal of its own', async () => {
    for (const code of ['40001', '40P01']) {
      const { dataSource } = failingWith([code, code]);
      const outcome = runWithConflictRetry(dataSource, () => Promise.resolve('done'), {
        maxAttempts: 2,
      });
      await expect(outcome).rejects.toBeInstanceOf(AppError);
      await expect(outcome).rejects.toMatchObject({ code: ErrorCode.CONFLICT, httpStatus: 409 });
    }
  });

  it('refuses only a lost race: another error on the last attempt keeps its own path', async () => {
    const { dataSource, isolations } = failingWith(['40001', '23P01']);
    const refusal = vi.fn(() => new AppError(ErrorCode.UNIT_UNAVAILABLE, 'taken'));
    await expect(
      runWithConflictRetry(dataSource, () => Promise.resolve('done'), { maxAttempts: 2, refusal }),
    ).rejects.toThrow('23P01');
    expect(refusal).not.toHaveBeenCalled();
    expect(isolations).toHaveLength(2);
  });

  it('never calls the refusal when an attempt succeeds', async () => {
    const { dataSource } = failingWith(['40001', '40001']);
    const refusal = vi.fn(() => new AppError(ErrorCode.UNIT_UNAVAILABLE, 'taken'));
    await expect(
      runWithConflictRetry(dataSource, () => Promise.resolve('done'), { maxAttempts: 3, refusal }),
    ).resolves.toBe('done');
    expect(refusal).not.toHaveBeenCalled();
  });

  it('keeps the serializable form the booking path uses', async () => {
    const { dataSource, isolations } = failingWith(['40001']);
    await expect(runSerializableWithRetry(dataSource, () => Promise.resolve('done'))).resolves.toBe(
      'done',
    );
    expect(isolations).toEqual(['SERIALIZABLE', 'SERIALIZABLE']);
  });

  it('passes the refusal through the serializable form too', async () => {
    const { dataSource } = failingWith(['40001', '40001']);
    await expect(
      runSerializableWithRetry(dataSource, () => Promise.resolve('done'), {
        maxAttempts: 2,
        refusal: () => new AppError(ErrorCode.UNIT_UNAVAILABLE, 'taken'),
      }),
    ).rejects.toMatchObject({ code: ErrorCode.UNIT_UNAVAILABLE });
  });
});

describe('a retry loop of its own, on its last attempt', () => {
  it('turns a lost race into the refusal, and returns anything else unchanged', () => {
    const refusal = () => new AppError(ErrorCode.STALE_VERSION, 'changed');
    expect(refusingLostConflict(failure('40001'), refusal)).toMatchObject({
      code: ErrorCode.STALE_VERSION,
    });
    expect(refusingLostConflict(failure('40P01'))).toMatchObject({ code: ErrorCode.CONFLICT });
    const constraint = failure('23505');
    expect(refusingLostConflict(constraint, refusal)).toBe(constraint);
    const plain = new Error('not a database error');
    expect(refusingLostConflict(plain)).toBe(plain);
  });
});
