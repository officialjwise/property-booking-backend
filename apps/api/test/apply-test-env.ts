import { applyTestEnv } from './test-env';

/**
 * Applies the test environment as an import side effect, the same way
 * `src/config/load-env.ts` loads `.env`.
 *
 * This exists for import ordering, which is not a detail here. `data-source.ts`
 * validates the whole environment at module scope, so importing it runs that
 * validation before any function body executes. A setup file that imports the
 * data source and then calls `applyTestEnv()` has already failed: the call is
 * dead code behind a validation that ran during the import.
 *
 * The failure is quiet and misleading. The suite reports no tests and an
 * unhandled `EnvironmentValidationError` naming a variable, which points at the
 * schema rather than at the ordering, and it only appears when the environment
 * is incomplete. A machine with a full `.env`, or CI with the variables in the
 * job, passes either way and hides the defect.
 *
 * So import this before anything that touches the data source, and let the
 * import do the work rather than a call.
 */
applyTestEnv();
