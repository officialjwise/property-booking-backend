import {
  RECOVERY_CODE_COUNT,
  digestRecoveryCode,
  generateRecoveryCode,
  generateRecoveryCodes,
  normaliseRecoveryCode,
} from './recovery-codes';

/** ACC-028. */
describe('recovery codes', () => {
  it('are twenty-four characters in six groups, without look-alike letters: 120 bits', () => {
    for (let index = 0; index < 200; index += 1) {
      expect(generateRecoveryCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{4}(-[0-9A-HJKMNP-TV-Z]{4}){5}$/);
    }
  });

  it('come ten at a time, all different', () => {
    const codes = generateRecoveryCodes();

    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
  });

  it('accept what a person types: any case, spaces, hyphens, and look-alikes', () => {
    expect(normaliseRecoveryCode('abcd-efgh-jk12-mnpq-rstv-wxyz')).toBe('ABCDEFGHJK12MNPQRSTVWXYZ');
    expect(normaliseRecoveryCode(' ABCD EFGH JK12 MNPQ RSTV WXYZ ')).toBe(
      'ABCDEFGHJK12MNPQRSTVWXYZ',
    );
    expect(normaliseRecoveryCode('ABCD-EFGH-JKIO-MNPQ-RSTV-WXYL')).toBe('ABCDEFGHJK10MNPQRSTVWXY1');
  });

  it('refuse anything that cannot be a code', () => {
    for (const input of [
      '',
      'ABCD-EFGH-JK12',
      'ABCD-EFGH-JK12-MNPQ-RSTV',
      'ABCD-EFGH-JK12-MNPQ-RSTV-WXYZ-0000',
      'ABCD-EFGH-JK12-MNPQ-RSTV-WXYU',
      'ABCD-EFGH-JK12-MNPQ-RSTV-WXY!',
    ]) {
      expect(normaliseRecoveryCode(input)).toBeNull();
    }
  });

  it('are stored as a keyed digest that is not the code', () => {
    const key = Buffer.alloc(32, 9);
    const digest = digestRecoveryCode(key, 'ABCDEFGHJK12');

    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toContain('ABCDEFGHJK12');
    expect(digestRecoveryCode(Buffer.alloc(32, 8), 'ABCDEFGHJK12')).not.toBe(digest);
  });
});
