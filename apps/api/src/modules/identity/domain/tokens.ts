import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/* ------------------------------------------------------------ access token */

export const ACCESS_TOKEN_ISSUER = 'pmtp';
export const ACCESS_TOKEN_AUDIENCE = 'pmtp-api';

/**
 * The claims in an access token, and nothing more. Roles, memberships and
 * status are deliberately absent: they are read from the database on every
 * request, so a revoked role or a suspended account takes effect on the next
 * call rather than when the token expires.
 */
export interface AccessTokenClaims {
  readonly iss: string;
  readonly aud: string;
  readonly typ: 'access';
  /** The user. */
  readonly sub: string;
  /** The session, which is checked on every request. */
  readonly sid: string;
  readonly iat: number;
  readonly exp: number;
}

export interface AccessTokenInput {
  readonly userId: string;
  readonly sessionId: string;
  readonly issuedAt: Date;
  readonly ttlSeconds: number;
  /** An access token never outlives the session it belongs to. */
  readonly sessionExpiresAt: Date;
}

export function buildAccessTokenClaims(input: AccessTokenInput): AccessTokenClaims {
  const iat = Math.floor(input.issuedAt.getTime() / 1_000);
  const sessionEnd = Math.floor(input.sessionExpiresAt.getTime() / 1_000);
  return {
    iss: ACCESS_TOKEN_ISSUER,
    aud: ACCESS_TOKEN_AUDIENCE,
    typ: 'access',
    sub: input.userId,
    sid: input.sessionId,
    iat,
    exp: Math.min(iat + input.ttlSeconds, sessionEnd),
  };
}

export interface VerifiedAccessToken {
  readonly userId: string;
  readonly sessionId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Shape-checks a payload whose signature has already been verified. */
export function readAccessTokenClaims(payload: unknown): VerifiedAccessToken | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const claims = payload as Partial<Record<keyof AccessTokenClaims, unknown>>;
  if (
    claims.typ !== 'access' ||
    typeof claims.sub !== 'string' ||
    !UUID.test(claims.sub) ||
    typeof claims.sid !== 'string' ||
    !UUID.test(claims.sid) ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number' ||
    claims.exp <= claims.iat
  ) {
    return null;
  }
  return {
    userId: claims.sub,
    sessionId: claims.sid,
    issuedAt: new Date(claims.iat * 1_000),
    expiresAt: new Date(claims.exp * 1_000),
  };
}

/* ---------------------------------------------------- impersonation token */

/**
 * A token for viewing the site as a user (ADM-025). Signed like an access
 * token, under its own `typ`, so `readAccessTokenClaims` refuses it: the live
 * channel, the refresh and anything else that reads access tokens never
 * accepts one. `sid` is the impersonation, `sub` the user, `act.sub` the
 * member of staff. Everything else (that it is still live, that the case and
 * the consent still stand, that the people are still who they were) is read
 * from the database on every request.
 */
export interface ImpersonationTokenClaims {
  readonly iss: string;
  readonly aud: string;
  readonly typ: 'impersonation';
  readonly sub: string;
  readonly sid: string;
  readonly act: { readonly sub: string };
  readonly iat: number;
  readonly exp: number;
}

export interface ImpersonationTokenInput {
  readonly impersonationId: string;
  readonly userId: string;
  readonly staffUserId: string;
  readonly issuedAt: Date;
  readonly expiresAt: Date;
}

export function buildImpersonationTokenClaims(
  input: ImpersonationTokenInput,
): ImpersonationTokenClaims {
  return {
    iss: ACCESS_TOKEN_ISSUER,
    aud: ACCESS_TOKEN_AUDIENCE,
    typ: 'impersonation',
    sub: input.userId,
    sid: input.impersonationId,
    act: { sub: input.staffUserId },
    iat: Math.floor(input.issuedAt.getTime() / 1_000),
    exp: Math.floor(input.expiresAt.getTime() / 1_000),
  };
}

export interface VerifiedImpersonationToken {
  readonly impersonationId: string;
  readonly userId: string;
  readonly staffUserId: string;
}

/** Shape-checks a payload whose signature has already been verified. */
export function readImpersonationTokenClaims(payload: unknown): VerifiedImpersonationToken | null {
  if (typeof payload !== 'object' || payload === null) {
    return null;
  }
  const claims = payload as Partial<Record<keyof ImpersonationTokenClaims, unknown>>;
  const act = claims.act as { sub?: unknown } | null | undefined;
  if (
    claims.typ !== 'impersonation' ||
    typeof claims.sub !== 'string' ||
    !UUID.test(claims.sub) ||
    typeof claims.sid !== 'string' ||
    !UUID.test(claims.sid) ||
    typeof act !== 'object' ||
    act === null ||
    typeof act.sub !== 'string' ||
    !UUID.test(act.sub) ||
    act.sub === claims.sub ||
    typeof claims.iat !== 'number' ||
    typeof claims.exp !== 'number' ||
    claims.exp <= claims.iat
  ) {
    return null;
  }
  return { impersonationId: claims.sid, userId: claims.sub, staffUserId: act.sub };
}

/**
 * The `typ` a token claims, read without verifying it, to decide whether it is
 * worth verifying. Never trust anything else read this way.
 */
export function peekTokenType(token: string): unknown {
  const body = token.split('.')[1];
  if (!body) {
    return undefined;
  }
  try {
    return tokenTypeOf(JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as unknown);
  } catch {
    return undefined;
  }
}

/** The `typ` of a verified payload, to send it to the right reader. */
export function tokenTypeOf(payload: unknown): unknown {
  return typeof payload === 'object' && payload !== null
    ? (payload as { typ?: unknown }).typ
    : undefined;
}

/* ----------------------------------------------------------- refresh token */

/**
 * A refresh token is `version ‖ session id ‖ generation ‖ MAC`, base64url.
 *
 * The session row stores only the current generation. Rotation bumps it in a
 * conditional update, so a token is single use (ACC-019). A token whose MAC
 * verifies but whose generation is behind the row's is, by construction, one
 * that was already used: that is reuse, and it revokes the family (ACC-020).
 * A token whose MAC fails is noise and changes nothing, so knowing a session
 * id is not enough to sign someone out.
 */
const REFRESH_VERSION = 1;
const REFRESH_BODY_BYTES = 1 + 16 + 4;
const REFRESH_MAC_BYTES = 32;
const REFRESH_TOKEN_BYTES = REFRESH_BODY_BYTES + REFRESH_MAC_BYTES;

export interface RefreshTokenClaims {
  readonly sessionId: string;
  readonly generation: number;
}

export function encodeRefreshToken(key: Buffer, claims: RefreshTokenClaims): string {
  if (!Number.isInteger(claims.generation) || claims.generation < 0) {
    throw new RangeError('A refresh token generation is a non-negative integer');
  }
  const body = Buffer.alloc(REFRESH_BODY_BYTES);
  body.writeUInt8(REFRESH_VERSION, 0);
  uuidToBytes(claims.sessionId).copy(body, 1);
  body.writeUInt32BE(claims.generation, 17);
  return Buffer.concat([body, refreshMac(key, body)]).toString('base64url');
}

/** Null for anything that is not a token this server issued. Never throws. */
export function decodeRefreshToken(key: Buffer, token: string): RefreshTokenClaims | null {
  const raw = Buffer.from(token, 'base64url');
  // Reject non-canonical encodings rather than accept two spellings of one token.
  if (raw.length !== REFRESH_TOKEN_BYTES || raw.toString('base64url') !== token) {
    return null;
  }
  if (raw.readUInt8(0) !== REFRESH_VERSION) {
    return null;
  }
  const body = raw.subarray(0, REFRESH_BODY_BYTES);
  const given = raw.subarray(REFRESH_BODY_BYTES);
  if (!timingSafeEqual(given, refreshMac(key, body))) {
    return null;
  }
  return {
    sessionId: bytesToUuid(body.subarray(1, 17)),
    generation: body.readUInt32BE(17),
  };
}

function refreshMac(key: Buffer, body: Buffer): Buffer {
  return createHmac('sha256', key).update('pmtp.refresh.v1').update(body).digest();
}

/* --------------------------------------------------------- one-time tokens */

export const OneTimeTokenPurpose = {
  EmailVerification: 'email_verification',
  PasswordReset: 'password_reset',
  MfaChallenge: 'mfa_challenge',
} as const;
export type OneTimeTokenPurpose = (typeof OneTimeTokenPurpose)[keyof typeof OneTimeTokenPurpose];

/**
 * ACC-006: at most fifteen minutes, and the database refuses anything longer.
 * The MFA challenge, which follows a correct password, is shorter still.
 */
export const ONE_TIME_TOKEN_TTL_SECONDS: Readonly<Record<OneTimeTokenPurpose, number>> = {
  email_verification: 900,
  password_reset: 900,
  mfa_challenge: 300,
};

/**
 * Wrong codes a sign-in challenge survives. The fifth kills it and the person
 * starts again from the password, on top of every failure counting towards
 * the identifier's lock: six digits are guessable only with unlimited tries.
 */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * The token value for a stored token row, derived rather than stored.
 *
 * Emails are sent by an outbox handler after the issuing transaction commits,
 * and the outbox payload is a database row. Deriving the token from the row id
 * under a server key means the handler can rebuild the link while neither the
 * token table nor the outbox ever holds the token: the database holds a digest
 * and an id, and neither is usable without the key.
 */
export function deriveOneTimeToken(
  key: Buffer,
  purpose: OneTimeTokenPurpose,
  tokenId: string,
): string {
  return createHmac('sha256', key)
    .update(`pmtp.one-time.v1:${purpose}:${tokenId}`)
    .digest('base64url');
}

/** What is stored and looked up. A token is 256 random-looking bits, so a fast hash is enough. */
export function digestOneTimeToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/* ----------------------------------------------------------------- helpers */

function uuidToBytes(uuid: string): Buffer {
  if (!UUID.test(uuid)) {
    throw new TypeError('Not a UUID');
  }
  return Buffer.from(uuid.replace(/-/g, ''), 'hex');
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
