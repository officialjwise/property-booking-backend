/**
 * What never reaches a log, a trace, a metric or an error tracker.
 *
 * This is an allowlist problem solved with a denylist, which is the weaker
 * approach, so the list is deliberately generous: it covers the field under
 * several plausible names and in the places payloads actually appear. When you
 * add a sensitive field anywhere, add it here in the same commit.
 *
 * Categories, from the specification's data classification:
 *   - credentials and tokens
 *   - one-time codes and recovery codes
 *   - payment payloads and instrument details
 *   - identity and verification evidence
 *   - precise location
 *   - message bodies and personal contact detail
 */

const SENSITIVE_KEYS = [
  // credentials and tokens
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'secret',
  'token',
  'accessToken',
  'refreshToken',
  'apiKey',
  'authorization',
  'cookie',
  'setCookie',
  'sessionId',
  'clientSecret',
  'privateKey',
  'signature',
  // A partner's key (PRT-002, PRT-003): sent as a header the request log never
  // records, and named here so an object carrying it is redacted too.
  'partnerKey',
  'secretHash',

  // one-time and recovery
  'otp',
  'otpCode',
  'code',
  'verificationCode',
  'recoveryCode',
  'recoveryCodes',
  'mfaSecret',
  'totpSecret',
  'challengeToken',
  'otpauthUri',

  // payments
  'cardNumber',
  'pan',
  'cvv',
  'cvc',
  'securityCode',
  'trackData',
  'track1',
  'track2',
  'expiryMonth',
  'expiryYear',
  'accountNumber',
  'iban',
  'bankAccount',
  'payoutAccount',
  'paymentPayload',
  'rawBody',
  'raw_body',

  // identity and verification
  'idNumber',
  'nationalId',
  'passportNumber',
  'licenceNumber',
  'evidence',
  'documentUrl',
  'dateOfBirth',
  // where an evidence file is stored
  'storageKey',

  // precise location. Never logged, at any level, for any reason.
  'latitude',
  'longitude',
  'lat',
  'lng',
  'coordinates',
  'position',
  'accuracyMetres',

  // personal contact and content
  'email',
  'phone',
  'phoneNumber',
  'messageBody',
  'body',
  'sourceIp',
  'sourceAddress',
] as const;

/** Prefixes where an object carrying one of the keys above can turn up. */
const CONTAINERS = [
  '',
  'req.body.',
  'req.query.',
  'req.params.',
  'req.headers.',
  'res.body.',
  'body.',
  'payload.',
  'data.',
  'context.',
  'err.context.',
  'variables.',
] as const;

function buildPaths(): string[] {
  const paths = new Set<string>();

  for (const container of CONTAINERS) {
    for (const key of SENSITIVE_KEYS) {
      paths.add(`${container}${key}`);
      // pino supports a single wildcard segment, which covers arrays of
      // objects such as `req.body.guests[*].email`.
      paths.add(`${container}*.${key}`);
    }
  }

  // Headers arrive lowercased and hyphenated, which the key list above misses.
  for (const header of [
    'authorization',
    'cookie',
    'set-cookie',
    'proxy-authorization',
    'x-api-key',
    'idempotency-key',
    'x-webhook-signature',
    'x-sandbox-signature',
  ]) {
    paths.add(`req.headers.${header}`);
    paths.add(`res.headers.${header}`);
    paths.add(`headers.${header}`);
  }

  return [...paths];
}

export const REDACTION_PATHS: readonly string[] = buildPaths();

/** Exported for the test that proves the list covers every category. */
export const SENSITIVE_KEY_LIST: readonly string[] = SENSITIVE_KEYS;

/**
 * Query parameters that locate someone or something: a search point, a map
 * viewport. A precise coordinate is never logged (CLAUDE.md), and a viewport
 * or a radius centre is often where the searcher is.
 */
const LOCATION_QUERY_KEYS = ['near', 'bbox', 'lat', 'lng', 'latitude', 'longitude', 'coordinates'];

const REDACTED_QUERY_KEYS = new Set(
  [...LOCATION_QUERY_KEYS, ...SENSITIVE_KEYS].map((key) => key.toLowerCase()),
);

/**
 * The request URL as it may be logged: every location parameter and every
 * sensitive one has its value replaced, the rest kept as sent. The request
 * serializer logs this, never the raw URL. NFR-036.
 */
export function redactUrl(url: string): string {
  const mark = url.indexOf('?');
  if (mark === -1) {
    return url;
  }
  const query = url
    .slice(mark + 1)
    .split('&')
    .map((pair) => {
      const equals = pair.indexOf('=');
      const rawKey = equals === -1 ? pair : pair.slice(0, equals);
      let key: string;
      try {
        key = decodeURIComponent(rawKey.replace(/\+/g, ' '));
      } catch {
        // A key that does not decode is not one we recognise; keep nothing of its value.
        return `${rawKey}=[REDACTED]`;
      }
      return REDACTED_QUERY_KEYS.has(key.toLowerCase()) && equals !== -1
        ? `${rawKey}=[REDACTED]`
        : pair;
    })
    .join('&');
  return `${url.slice(0, mark)}?${query}`;
}
