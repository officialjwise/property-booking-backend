import {
  TOTP_DEFAULTS,
  base32Decode,
  base32Encode,
  hotp,
  matchTotp,
  otpauthUri,
  timeStep,
  totp,
  type HmacAlgorithm,
} from './totp';

/**
 * ACC-026 and ACC-027, against the specifications' own test vectors.
 *
 * RFC 6238 appendix B states one seed in its prose but its reference code
 * uses a seed sized to each hash: 20 bytes for SHA-1, 32 for SHA-256, 64 for
 * SHA-512 (erratum 2866). The published values only match the reference
 * seeds, so those are what is used here.
 */
const SEEDS: Readonly<Record<HmacAlgorithm, Buffer>> = {
  sha1: Buffer.from('12345678901234567890'),
  sha256: Buffer.from('12345678901234567890123456789012'),
  sha512: Buffer.from('1234567890123456789012345678901234567890123456789012345678901234'),
};

describe('RFC 6238 TOTP test vectors (appendix B)', () => {
  const vectors: ReadonlyArray<[number, HmacAlgorithm, string]> = [
    [59, 'sha1', '94287082'],
    [59, 'sha256', '46119246'],
    [59, 'sha512', '90693936'],
    [1_111_111_109, 'sha1', '07081804'],
    [1_111_111_109, 'sha256', '68084774'],
    [1_111_111_109, 'sha512', '25091201'],
    [1_111_111_111, 'sha1', '14050471'],
    [1_111_111_111, 'sha256', '67062674'],
    [1_111_111_111, 'sha512', '99943326'],
    [1_234_567_890, 'sha1', '89005924'],
    [1_234_567_890, 'sha256', '91819424'],
    [1_234_567_890, 'sha512', '93441116'],
    [2_000_000_000, 'sha1', '69279037'],
    [2_000_000_000, 'sha256', '90698825'],
    [2_000_000_000, 'sha512', '38618901'],
    [20_000_000_000, 'sha1', '65353130'],
    [20_000_000_000, 'sha256', '77737706'],
    [20_000_000_000, 'sha512', '47863826'],
  ];

  it.each(vectors)('at T=%i with %s gives %s', (seconds, algorithm, expected) => {
    expect(totp(SEEDS[algorithm], seconds, { algorithm, digits: 8, periodSeconds: 30 })).toBe(
      expected,
    );
  });

  it('computes the time step from the Unix epoch', () => {
    expect(timeStep(59)).toBe(1);
    expect(timeStep(1_111_111_109)).toBe(0x23523ec);
    expect(timeStep(20_000_000_000)).toBe(0x27bc86aa);
  });
});

describe('RFC 4226 HOTP test vectors (appendix D)', () => {
  const expected = [
    '755224',
    '287082',
    '359152',
    '969429',
    '338314',
    '254676',
    '287922',
    '162583',
    '399871',
    '520489',
  ];

  it.each(expected.map((code, counter) => [counter, code] as const))(
    'counter %i gives %s',
    (counter, code) => {
      expect(hotp(SEEDS.sha1, counter, 6, 'sha1')).toBe(code);
    },
  );

  it('refuses a negative or fractional counter', () => {
    expect(() => hotp(SEEDS.sha1, -1)).toThrow(RangeError);
    expect(() => hotp(SEEDS.sha1, 1.5)).toThrow(RangeError);
  });
});

describe('verifying a code (ACC-027)', () => {
  const secret = SEEDS.sha1;
  const now = 1_780_315_215; // mid-step
  const step = timeStep(now);
  const codeFor = (stepOffset: number) => hotp(secret, step + stepOffset);

  it('accepts the current step and reports which step matched', () => {
    expect(matchTotp(secret, codeFor(0), now)).toBe(step);
  });

  it('accepts at most one step of drift either way', () => {
    expect(matchTotp(secret, codeFor(-1), now)).toBe(step - 1);
    expect(matchTotp(secret, codeFor(1), now)).toBe(step + 1);
  });

  it('refuses two steps of drift', () => {
    expect(matchTotp(secret, codeFor(-2), now)).toBeNull();
    expect(matchTotp(secret, codeFor(2), now)).toBeNull();
  });

  it('refuses anything that is not six digits', () => {
    for (const code of ['', '12345', '1234567', 'abcdef', ' 12345', `${codeFor(0)} `]) {
      expect(matchTotp(secret, code, now)).toBeNull();
    }
  });

  it('refuses a code made with another secret', () => {
    expect(matchTotp(Buffer.alloc(20, 7), codeFor(0), now)).toBeNull();
  });

  it('reports the step, so the same code cannot be used again within its window', () => {
    // The refusal of a reused step is an atomic update in the database; see
    // test/integration/identity-mfa.spec.ts. Here: the same code always maps
    // to the same step, which is what makes that update sufficient.
    expect(matchTotp(secret, codeFor(0), now)).toBe(matchTotp(secret, codeFor(0), now + 29));
  });
});

describe('base32 (RFC 4648)', () => {
  it.each([
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ])('encodes %j as %j and back', (plain, encoded) => {
    expect(base32Encode(Buffer.from(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString()).toBe(plain);
  });

  it('decodes padded and lower-case input', () => {
    expect(base32Decode('mzxw6ytboi======').toString()).toBe('foobar');
  });

  it('refuses characters outside the alphabet', () => {
    expect(() => base32Decode('MZXW1')).toThrow(TypeError);
  });
});

describe('otpauth URI', () => {
  it('carries the issuer, the account and the parameters an authenticator needs', () => {
    const uri = otpauthUri({
      issuer: 'PropertyBooking',
      accountName: 'ama@example.test',
      secret: Buffer.from('12345678901234567890'),
    });

    expect(uri).toBe(
      'otpauth://totp/PropertyBooking:ama%40example.test?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=PropertyBooking&algorithm=SHA1&digits=6&period=30',
    );
    expect(TOTP_DEFAULTS).toEqual({ algorithm: 'sha1', digits: 6, periodSeconds: 30 });
  });
});
