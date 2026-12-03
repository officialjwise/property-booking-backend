import type { DataSource, EntityManager } from 'typeorm';
import { runSerializableWithRetry, runWithConflictRetry, type IsolationLevel } from './transaction';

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

  it('gives up after the attempts allowed, with the engine’s own error', async () => {
    const { dataSource, isolations } = failingWith(['40P01', '40P01', '40P01']);
    await expect(
      runWithConflictRetry(dataSource, () => Promise.resolve('done'), { maxAttempts: 2 }),
    ).rejects.toThrow('40P01');
    expect(isolations).toHaveLength(2);
  });

  it('keeps the serializable form the booking path uses', async () => {
    const { dataSource, isolations } = failingWith(['40001']);
    await expect(runSerializableWithRetry(dataSource, () => Promise.resolve('done'))).resolves.toBe(
      'done',
    );
    expect(isolations).toEqual(['SERIALIZABLE', 'SERIALIZABLE']);
  });
});
