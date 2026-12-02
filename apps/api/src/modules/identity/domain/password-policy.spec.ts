import { CorpusBreachedPasswordChecker } from '../infrastructure/corpus-breached-password-checker';
import { CORPUS_ENTRY_COUNT } from '../infrastructure/breached-password-corpus.data';
import {
  PASSWORD_MAX_LENGTH,
  PASSWORD_MIN_LENGTH,
  PasswordViolation,
  evaluatePasswordPolicy,
  passwordLength,
} from './password-policy';

/** ACC-011. Length and a breached-credential check, no composition rules. */
describe('password policy (ACC-011)', () => {
  const corpus = new CorpusBreachedPasswordChecker();
  const isBreached = (password: string) => corpus.isBreached(password);
  const check = (password: string, email?: string) =>
    evaluatePasswordPolicy(password, { email }, isBreached);

  it('accepts a long passphrase with no symbols, digits or capitals', () => {
    // Composition rules are deliberately absent: length resists guessing.
    expect(check('tangerine osprey velvet harbour')).toEqual([]);
  });

  it('refuses anything shorter than the minimum', () => {
    expect(check('a'.repeat(PASSWORD_MIN_LENGTH - 1))).toContain(PasswordViolation.TooShort);
    expect(check('tangerine-ok')).toEqual([]); // exactly twelve
  });

  it('refuses anything longer than the maximum, bounding hashing work', () => {
    expect(check('x'.repeat(PASSWORD_MAX_LENGTH + 1))).toEqual([PasswordViolation.TooLong]);
    expect(check('xq7'.repeat(42) + 'xq')).toEqual([]); // exactly 128, not breached
  });

  it('counts characters a person would count, not UTF-16 code units', () => {
    // Twelve emoji are twenty-four code units and twelve characters.
    expect(passwordLength('🔑'.repeat(12))).toBe(12);
    expect(check('🔑'.repeat(11))).toContain(PasswordViolation.TooShort);
    // NFKC folds a compatibility form before counting.
    expect(passwordLength('ﬁ')).toBe(2);
  });

  describe('breached-credential check', () => {
    it('loads the whole bundled corpus', () => {
      expect(corpus.size).toBe(CORPUS_ENTRY_COUNT);
      expect(CORPUS_ENTRY_COUNT).toBeGreaterThan(30_000);
    });

    it.each(['123456789012', 'passwordpassword', 'qwerty123456', '1q2w3e4r5t6y', 'password1234'])(
      'refuses %s, which appears in a breach corpus',
      (password) => {
        expect(check(password)).toEqual([PasswordViolation.Breached]);
      },
    );

    it('matches regardless of case and compatibility form', () => {
      expect(check('PasswordPassword')).toEqual([PasswordViolation.Breached]);
      // Full-width digits fold to ASCII under NFKC.
      expect(check('１２３４５６７８９０１２')).toEqual([PasswordViolation.Breached]);
    });

    it('does not refuse an uncommon passphrase', () => {
      expect(corpus.isBreached('correct horse battery staple')).toBe(false);
      expect(corpus.isBreached('kwame-mensah-accra-2026!')).toBe(false);
    });
  });

  describe('context', () => {
    it('refuses a password containing the email address local part', () => {
      expect(check('ama.mensah-and-more', 'Ama.Mensah@example.test')).toEqual([
        PasswordViolation.ContainsEmail,
      ]);
    });

    it('ignores a local part too short to be meaningful', () => {
      expect(check('tangerine-osprey-velvet', 'ost@example.test')).toEqual([]);
    });
  });

  it('reports every violation at once', () => {
    expect(check('ama1', 'ama1@example.test')).toEqual([
      PasswordViolation.TooShort,
      PasswordViolation.ContainsEmail,
    ]);
  });
});
