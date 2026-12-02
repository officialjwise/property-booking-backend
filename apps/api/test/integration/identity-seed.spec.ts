import { AssuranceLevel, PlatformRole } from '@officialjwise/property-booking-contracts';
import { IDENTITY_SEED, seedIdentity } from '../../src/modules/identity/public';
import { CompleteMfaSignInUseCase } from '../../src/modules/identity/application/sessions/complete-mfa-sign-in.use-case';
import { base32Decode } from '../../src/modules/identity/domain/totp';
import { truncateAll } from '../database-harness';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';
import { challengeFor, signIn, signInWithTotp, subjectOf } from '../support/identity-flows';

/** The local-development accounts work exactly as `docs/operations/local-development.md` says. */
describe('identity seed', () => {
  let harness: ApplicationHarness;
  const { administrator, guest, password } = IDENTITY_SEED;

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
  });

  afterAll(async () => {
    await harness.close();
  });

  it.each(['staging', 'production'] as const)('refuses to run in %s', async (env) => {
    await expect(seedIdentity(harness.dataSource, { ...harness.config, env })).rejects.toThrow(
      /only in development or test/,
    );
    expect(await harness.dataSource.query(`SELECT 1 FROM users`)).toEqual([]);
  });

  it('seeds a guest and an administrator with two-step verification, and re-runs cleanly', async () => {
    await seedIdentity(harness.dataSource, harness.config);
    await seedIdentity(harness.dataSource, harness.config);

    await expect(signIn(harness, guest.email, password)).resolves.toMatchObject({
      outcome: 'authenticated',
    });

    const tokens = await signInWithTotp(
      harness,
      administrator.email,
      base32Decode(administrator.totpSecret),
      password,
    );
    expect(tokens.assuranceLevel).toBe(AssuranceLevel.MultiFactor);
    expect((await subjectOf(harness, tokens.accessToken)).platformRoles).toEqual([
      PlatformRole.Administrator,
    ]);

    const challenge = await challengeFor(harness, administrator.email, password);
    await expect(
      harness.moduleRef.get(CompleteMfaSignInUseCase).execute({
        challengeToken: challenge.challengeToken,
        recoveryCode: administrator.recoveryCodes[0],
        origin: ORIGIN,
      }),
    ).resolves.toMatchObject({ assuranceLevel: AssuranceLevel.MultiFactor });

    const counts = await harness.dataSource.query<
      Array<{ users: number; factors: number; codes: number; consents: number }>
    >(
      `SELECT (SELECT count(*)::int FROM users) AS users,
              (SELECT count(*)::int FROM mfa_factors WHERE status = 'active') AS factors,
              (SELECT count(*)::int FROM mfa_recovery_codes) AS codes,
              (SELECT count(*)::int FROM consent_records) AS consents`,
    );
    expect(counts[0]).toEqual({ users: 2, factors: 1, codes: 10, consents: 4 });
  });
});
