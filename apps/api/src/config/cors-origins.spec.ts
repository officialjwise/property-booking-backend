import { parseEnv } from './env.schema';
import { parseCorsOrigin } from './cors-origins';

const MINIMUM = {
  DATABASE_URL: 'postgresql://user@localhost:5432/db',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  MFA_ENCRYPTION_KEY: 'm'.repeat(32),
} satisfies NodeJS.ProcessEnv;

function matches(pattern: string, origin: string): boolean {
  const parsed = parseCorsOrigin(pattern);
  return typeof parsed === 'string' ? parsed === origin : parsed.test(origin);
}

describe('CORS_ORIGINS entries', () => {
  it('keeps an exact origin exact', () => {
    expect(parseCorsOrigin('https://abode-kappa.vercel.app')).toBe(
      'https://abode-kappa.vercel.app',
    );
    expect(parseCorsOrigin('http://localhost:5173')).toBe('http://localhost:5173');
  });

  describe('a preview pattern', () => {
    const PREVIEWS = 'https://abode-*-acme.vercel.app';

    it.each([
      'https://abode-a1b2c3d4e-acme.vercel.app',
      'https://abode-git-feature-login-acme.vercel.app',
    ])('matches the project’s own preview %s', (origin) => {
      expect(matches(PREVIEWS, origin)).toBe(true);
    });

    it.each([
      ['another team’s preview', 'https://abode-a1b2c3d4e-other.vercel.app'],
      ['another project', 'https://other-a1b2c3d4e-acme.vercel.app'],
      ['a dot smuggled into the wildcard', 'https://abode-x.evil-acme.vercel.app'],
      ['a host that merely ends the same', 'https://abode-x-acme.vercel.app.evil.example'],
      ['a prefix before the project', 'https://evil-abode-x-acme.vercel.app'],
      ['plain http', 'http://abode-a1b2c3d4e-acme.vercel.app'],
      ['another port', 'https://abode-a1b2c3d4e-acme.vercel.app:8443'],
      ['an empty wildcard', 'https://abode--acme.vercel.app'],
    ])('does not match %s', (_case, origin) => {
      expect(matches(PREVIEWS, origin)).toBe(false);
    });

    it('may stand for a whole label under a domain deep enough to be the platform’s own', () => {
      expect(
        matches('https://*.preview.example.com', 'https://abode-git-main.preview.example.com'),
      ).toBe(true);
      expect(matches('https://*.preview.example.com', 'https://preview.example.com')).toBe(false);
    });
  });

  /**
   * Staging's pattern since 2026-12-18: a preview domain the product owner
   * owns, so nobody else can create a name it matches, unlike one under
   * `vercel.app`. docs/operations/deployment.md records it.
   */
  describe('staging’s preview domain', () => {
    const STAGING = 'https://*.preview.bytebeaconenterprise.com';

    it.each([
      'https://abode-git-main-acme.preview.bytebeaconenterprise.com',
      'https://abode-a1b2c3d4e.preview.bytebeaconenterprise.com',
    ])('matches a preview at %s', (origin) => {
      expect(matches(STAGING, origin)).toBe(true);
    });

    it.each([
      ['the frontend itself, which is listed exactly', 'https://bytebeaconenterprise.com'],
      ['the preview domain itself', 'https://preview.bytebeaconenterprise.com'],
      ['the API', 'https://api.bytebeaconenterprise.com'],
      ['two labels below it', 'https://a.b.preview.bytebeaconenterprise.com'],
      [
        'a host that ends the same elsewhere',
        'https://x.preview.bytebeaconenterprise.com.evil.example',
      ],
      ['a lookalike domain', 'https://x.preview-bytebeaconenterprise.com'],
      ['plain http', 'http://abode.preview.bytebeaconenterprise.com'],
      ['a Vercel preview', 'https://abode-a1b2c3d4e-acme.vercel.app'],
    ])('does not match %s', (_case, origin) => {
      expect(matches(STAGING, origin)).toBe(false);
    });
  });

  it.each([
    ['every site on a shared host', 'https://*.vercel.app'],
    ['every site in a top-level domain', 'https://*.com'],
    ['any origin at all', '*'],
    ['a wildcard below the leftmost label', 'https://abode.*.vercel.app'],
    ['a wildcard scheme', '*://abode-kappa.vercel.app'],
    ['plain http', 'http://abode-*-acme.vercel.app'],
    ['a path', 'https://abode-*-acme.vercel.app/app'],
    ['a character no host has', 'https://abode_*-acme.vercel.app'],
  ])('refuses a pattern for %s', (_case, pattern) => {
    expect(() => parseCorsOrigin(pattern)).toThrow(/CORS_ORIGINS pattern/);
  });

  it('is checked when the environment is read, so a bad pattern stops the boot', () => {
    expect(
      parseEnv({
        ...MINIMUM,
        CORS_ORIGINS: 'https://app.example.com, https://abode-*-acme.vercel.app',
      }).CORS_ORIGINS,
    ).toEqual(['https://app.example.com', 'https://abode-*-acme.vercel.app']);
    expect(() => parseEnv({ ...MINIMUM, CORS_ORIGINS: 'https://*.vercel.app' })).toThrow(
      /would trust every site under vercel\.app/,
    );
  });
});
