import * as argon2 from 'argon2';
import {
  ARGON2ID_PARAMETERS,
  Argon2idPasswordHasher,
  RoutingPasswordHasher,
  ScryptPasswordHasher,
  createPasswordHasher,
} from './password-hashers';

/**
 * ACC-012. Real hashing, no I/O: these run in the unit suite. The scrypt
 * hasher is given a small cost so the suite stays fast; the cost parameter
 * is exactly what the rehash rule is about, so that is no loss.
 */
describe('password hashing (ACC-012)', () => {
  const cheapScrypt = new ScryptPasswordHasher({ logN: 10, blockSize: 8, parallelization: 1 });
  const argon = new Argon2idPasswordHasher(argon2);

  describe('argon2id', () => {
    it('encodes the algorithm and parameters in the stored hash', async () => {
      const hash = await argon.hash('tangerine osprey velvet');

      expect(hash.startsWith('$argon2id$')).toBe(true);
      expect(hash).toContain(
        `m=${ARGON2ID_PARAMETERS.memoryCost},t=${ARGON2ID_PARAMETERS.timeCost},p=${ARGON2ID_PARAMETERS.parallelism}`,
      );
    });

    it('verifies the right password and refuses a wrong one', async () => {
      const hash = await argon.hash('tangerine osprey velvet');

      await expect(argon.verify(hash, 'tangerine osprey velvet')).resolves.toBe(true);
      await expect(argon.verify(hash, 'tangerine osprey velvex')).resolves.toBe(false);
    });

    it('salts, so one password never hashes the same twice', async () => {
      expect(await argon.hash('same')).not.toBe(await argon.hash('same'));
    });

    it('treats a malformed hash as a failed verification, not an error', async () => {
      await expect(argon.verify('$argon2id$garbage', 'anything')).resolves.toBe(false);
    });

    it('asks for a rehash once the parameters are raised', async () => {
      const weaker = new Argon2idPasswordHasher(argon2, {
        memoryCost: 8_192,
        timeCost: 1,
        parallelism: 1,
      });
      const old = await weaker.hash('tangerine osprey velvet');

      expect(weaker.needsRehash(old)).toBe(false);
      expect(argon.needsRehash(old)).toBe(true);
    });
  });

  describe('scrypt fallback', () => {
    it('round-trips with a self-describing PHC string', async () => {
      const hash = await cheapScrypt.hash('tangerine osprey velvet');

      expect(hash).toMatch(/^\$scrypt\$ln=10,r=8,p=1\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$/);
      await expect(cheapScrypt.verify(hash, 'tangerine osprey velvet')).resolves.toBe(true);
      await expect(cheapScrypt.verify(hash, 'wrong')).resolves.toBe(false);
    });

    it('verifies with the parameters stored in the hash, not the current ones', async () => {
      const hash = await cheapScrypt.hash('tangerine osprey velvet');
      const stronger = new ScryptPasswordHasher({ logN: 11, blockSize: 8, parallelization: 1 });

      await expect(stronger.verify(hash, 'tangerine osprey velvet')).resolves.toBe(true);
      expect(stronger.needsRehash(hash)).toBe(true);
      expect(cheapScrypt.needsRehash(hash)).toBe(false);
    });

    it('refuses absurd stored parameters rather than burning the CPU', async () => {
      await expect(cheapScrypt.verify('$scrypt$ln=40,r=8,p=1$c2FsdA$aGFzaA', 'x')).resolves.toBe(
        false,
      );
    });
  });

  describe('routing between algorithms', () => {
    const router = new RoutingPasswordHasher(argon, [cheapScrypt]);

    it('hashes new passwords with the preferred algorithm', async () => {
      expect((await router.hash('tangerine osprey velvet')).startsWith('$argon2id$')).toBe(true);
    });

    it('still verifies hashes from the other algorithm, and asks to upgrade them', async () => {
      const legacy = await cheapScrypt.hash('tangerine osprey velvet');

      await expect(router.verify(legacy, 'tangerine osprey velvet')).resolves.toBe(true);
      expect(router.needsRehash(legacy)).toBe(true);
    });

    it('refuses a hash from an algorithm it does not know', async () => {
      await expect(router.verify('$2b$12$bcryptishhashvalue', 'anything')).resolves.toBe(false);
      expect(router.needsRehash('$2b$12$bcryptishhashvalue')).toBe(true);
    });

    it('normalises to NFKC, so composed and decomposed accents are one password', async () => {
      const composed = 'café au lait sur la plage';
      const decomposed = 'café au lait sur la plage';
      const hash = await router.hash(composed);

      await expect(router.verify(hash, decomposed)).resolves.toBe(true);
    });
  });

  it('prefers argon2id where the native binding loads', async () => {
    const hasher = await createPasswordHasher();

    expect(hasher.preferredPrefix).toBe('$argon2id$');
  });
});
