import { AdvancedConsoleLogger } from 'typeorm';
import { QueryLogger } from './query-logger';

const STATEMENT = `INSERT INTO "viewing_assignments"("id", "user_id", "period") VALUES ($1, $2, $3)`;

function driverError(code: string): Error {
  return Object.assign(new Error('could not serialize access'), { code });
}

/** Everything the console was given while `run` ran. */
function printed(run: () => void): string {
  const lines: string[] = [];
  const capture = (...parts: unknown[]) => {
    lines.push(parts.map(String).join(' '));
  };
  const spies = (['log', 'info', 'warn', 'error'] as const).map((level) =>
    vi.spyOn(console, level).mockImplementation(capture),
  );
  try {
    run();
  } finally {
    spies.forEach((spy) => spy.mockRestore());
  }
  return lines.join('\n');
}

describe('the query logger on a lost race', () => {
  it('never prints the statement of a 40001 or a 40P01, or its parameters', () => {
    for (const code of ['40001', '40P01']) {
      const output = printed(() =>
        new QueryLogger(['error']).logQueryError(driverError(code), STATEMENT, [
          'secret-parameter',
        ]),
      );
      expect(output).toContain(`SQLSTATE ${code}`);
      expect(output).not.toContain('viewing_assignments');
      expect(output).not.toContain('INSERT');
      expect(output).not.toContain('secret-parameter');
    }
  });

  it('leaves every other failed statement on its existing path, parameters still dropped', () => {
    const parent = vi.spyOn(AdvancedConsoleLogger.prototype, 'logQueryError');
    try {
      printed(() =>
        new QueryLogger(['error']).logQueryError(driverError('23P01'), STATEMENT, ['secret']),
      );
      expect(parent).toHaveBeenCalledWith(
        'Database statement failed',
        STATEMENT,
        undefined,
        undefined,
      );
    } finally {
      parent.mockRestore();
    }
  });

  it('prints nothing for a lost race when query errors are not logged', () => {
    expect(
      printed(() => new QueryLogger(['schema']).logQueryError(driverError('40001'), STATEMENT)),
    ).toBe('');
  });
});
