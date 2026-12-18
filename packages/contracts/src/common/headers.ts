/**
 * Header names used across the API.
 *
 * Exported as constants so the backend, the tests and every client agree on the
 * spelling. A typo in a header name is the kind of bug that only shows up in
 * production logs.
 */
export const Header = {
  /** Assigned if absent. Echoed on every response and present in every log line. */
  CorrelationId: 'x-correlation-id',
  /** Required on any mutation with money or inventory effects. */
  IdempotencyKey: 'idempotency-key',
  /** Optimistic concurrency on aggregates that expose a version. */
  IfMatchVersion: 'if-match-version',
  /** Set by the API on rate-limited responses. */
  RetryAfter: 'retry-after',
  RateLimitLimit: 'x-ratelimit-limit',
  RateLimitRemaining: 'x-ratelimit-remaining',
  RateLimitReset: 'x-ratelimit-reset',
  /** Provider signature over the raw webhook body. */
  WebhookSignature: 'x-webhook-signature',
  WebhookTimestamp: 'x-webhook-timestamp',
  /**
   * A partner's own key (PRT-002). Accepted on the partner surface,
   * `/api/v1/partner/`, and refused everywhere else.
   */
  PartnerKey: 'x-partner-key',
  /** Returned on every response so a client can pin the contract version. */
  ApiVersion: 'x-api-version',
  /**
   * On every response to a request made while viewing the site as a user
   * (ADM-025): the impersonation's id. Its presence is the signal that the
   * session is impersonated: show it, plainly, on every screen.
   */
  ImpersonationId: 'x-impersonation-id',
  /** With `x-impersonation-id`: when the impersonation ends, an ISO 8601 instant. */
  ImpersonationExpiresAt: 'x-impersonation-expires-at',
} as const;

export type HeaderName = (typeof Header)[keyof typeof Header];

export const API_VERSION = 'v1';
export const API_BASE_PATH = '/api/v1';
