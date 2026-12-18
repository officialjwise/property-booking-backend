import { ErrorCode, type ApiErrorDetail } from '@officialjwise/property-booking-contracts';

/**
 * Every deliberate failure in this codebase is an `AppError`.
 *
 * One class rather than forty subclasses: the code carries the meaning, the
 * table below carries the HTTP mapping, and the compiler forces the table to
 * stay exhaustive when a new code is added to the contracts package.
 *
 * Anything that is not an `AppError` reaching the filter is a bug, and is
 * reported to the client as a bare `INTERNAL_ERROR` with no detail.
 */

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  /* transport */
  VALIDATION_FAILED: 422,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
  FEATURE_DISABLED: 403,

  /* idempotency and concurrency */
  IDEMPOTENCY_KEY_REQUIRED: 400,
  IDEMPOTENCY_KEY_CONFLICT: 409,
  IDEMPOTENT_REQUEST_IN_PROGRESS: 409,
  STALE_VERSION: 409,

  /* auth */
  INVALID_CREDENTIALS: 401,
  ACCOUNT_NOT_VERIFIED: 403,
  ACCOUNT_LOCKED: 423,
  ACCOUNT_SUSPENDED: 403,
  TOKEN_EXPIRED: 401,
  TOKEN_REUSE_DETECTED: 401,
  REFRESH_COOKIE_MISSING: 401,
  CROSS_SITE_REQUEST_REFUSED: 403,
  IMPERSONATION_READ_ONLY: 403,
  MFA_REQUIRED: 401,
  MFA_INVALID: 401,
  MFA_ENROLMENT_REQUIRED: 403,
  STEP_UP_REQUIRED: 403,
  VERIFICATION_TOKEN_INVALID: 422,
  ACCOUNT_CLOSURE_BLOCKED: 409,

  /* organization and authority */
  ORGANIZATION_INACTIVE: 403,
  LAST_ADMINISTRATOR: 409,
  MEMBERSHIP_REQUIRED: 403,
  INVITATION_INVALID: 404,
  ORGANIZATION_STATE_INVALID: 409,
  MANDATE_MISSING: 403,
  MANDATE_REVOKED: 403,
  MANDATE_EXPIRED: 403,
  EXCLUSIVE_MANDATE_CONFLICT: 409,
  MANDATE_STATE_INVALID: 409,
  LICENCE_INVALID: 403,
  VERIFICATION_REQUIRED: 403,

  /* verification */
  VERIFICATION_CASE_OPEN: 409,
  VERIFICATION_STATE_INVALID: 409,
  EVIDENCE_REJECTED: 422,
  QUEUE_ITEM_CLAIMED: 409,
  APPEAL_NOT_PERMITTED: 409,

  /* listing */
  PUBLISH_GATE_FAILED: 422,
  LISTING_NOT_PUBLISHED: 404,
  LISTING_STATE_INVALID: 409,
  MEDIA_REJECTED: 422,
  MEDIA_LIMIT_REACHED: 409,
  STOREFRONT_SLUG_UNAVAILABLE: 409,
  STOREFRONT_CLAIM_REFUSED: 422,
  STOREFRONT_ASSET_INVALID: 422,
  STOREFRONT_REVISION_STATE_INVALID: 409,
  AD_PLACEMENT_NOT_PRICED: 422,
  AD_PRICING_MODEL_UNAVAILABLE: 422,
  AD_TARGETING_PROHIBITED: 422,
  AD_CAMPAIGN_STATE_INVALID: 409,
  AD_BUDGET_BELOW_SPEND: 409,
  ADVERTISING_BILLING_OFF: 409,
  SUBSCRIPTION_BILLING_OFF: 409,
  SUBSCRIPTION_PLAN_NOT_OFFERED: 409,
  SUBSCRIPTION_EXISTS: 409,
  SUBSCRIPTION_STATE_INVALID: 409,
  ENTITLEMENT_REQUIRED: 403,

  /* partners */
  PARTNER_ACCESS_REFUSED: 403,
  PARTNER_SURFACE_ONLY: 403,
  PARTNER_VOLUME_EXCEEDED: 429,
  PARTNER_CREDENTIAL_STATE_INVALID: 409,
  REFERRAL_LINK_INVALID: 422,
  REFERRAL_TERMS_REQUIRED: 409,
  REFERRAL_TOKEN_INVALID: 422,

  /* rates and inventory */
  UNIT_UNAVAILABLE: 409,
  CAPACITY_EXCEEDED: 409,
  RESTRICTION_VIOLATED: 422,
  OUTSIDE_BOOKABLE_HORIZON: 422,
  NO_ACTIVE_RATE_PLAN: 409,

  /* booking */
  QUOTE_EXPIRED: 410,
  PRICE_MISMATCH: 409,
  HOLD_EXPIRED: 410,
  RESERVATION_EXPIRED: 410,
  HOLD_LIMIT_REACHED: 429,
  BOOKING_STATE_INVALID: 409,
  CANCELLATION_NOT_PERMITTED: 422,
  AMENDMENT_REQUIRES_PAYMENT: 409,

  /* payment */
  PAYMENT_NOT_VERIFIED: 402,
  PAYMENT_INTENT_EXPIRED: 410,
  WEBHOOK_SIGNATURE_INVALID: 401,
  REFUND_EXCEEDS_CAPTURED: 422,
  PAYOUT_SELF_APPROVAL: 403,
  PAYOUT_WITHHELD: 409,
  LEDGER_IMBALANCE: 500,
  POSTING_ALREADY_REVERSED: 409,

  /* listing fees */
  LISTING_FEE_NOT_SCHEDULED: 409,
  LISTING_FEE_CHANGE_TOO_EARLY: 409,
  LISTING_FEE_INVOICE_OPEN: 409,
  LISTING_FEE_INVOICE_STATE_INVALID: 409,
  LISTING_FEE_COLLECTION_OFF: 409,
  LISTING_FEE_DISPUTE_STATE_INVALID: 409,
  RECONCILIATION_ITEM_NOT_OPEN: 409,

  /* enquiries, leads, offers */
  ENQUIRY_REQUIRED: 409,
  LEAD_STATE_INVALID: 409,
  OFFER_STATE_INVALID: 409,
  CONTACT_DISCLOSURE_NOT_PERMITTED: 403,
  ASSIGNEE_NOT_ELIGIBLE: 422,

  /* viewing */
  VIEWING_STATE_INVALID: 409,
  ATTENDEE_UNAVAILABLE: 409,

  /* tracking */
  TRACKING_CONSENT_REQUIRED: 403,
  TRACKING_SESSION_TERMINATED: 410,
  TRACKING_NOT_PARTICIPANT: 403,
  TRACKING_TASK_NOT_LIVE: 409,

  /* partner */
  PARTNER_SCOPE_DENIED: 403,
  PARTNER_CONTRACT_INACTIVE: 403,

  /* settings */
  SETTING_CHANGE_PENDING: 409,
};

export interface AppErrorOptions {
  readonly details?: readonly ApiErrorDetail[];
  /** Every unmet condition at once, for `PUBLISH_GATE_FAILED`. */
  readonly unmetConditions?: readonly string[];
  readonly retryAfterSeconds?: number;
  /** Never serialised to the client. For logs only. */
  readonly context?: Readonly<Record<string, unknown>>;
  readonly cause?: unknown;
  /** Override the table only with a stated reason. */
  readonly httpStatus?: number;
}

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly httpStatus: number;
  readonly details?: readonly ApiErrorDetail[];
  readonly unmetConditions?: readonly string[];
  readonly retryAfterSeconds?: number;
  readonly context?: Readonly<Record<string, unknown>>;

  constructor(code: ErrorCode, message?: string, options: AppErrorOptions = {}) {
    super(message ?? defaultMessage(code), { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.httpStatus = options.httpStatus ?? STATUS_BY_CODE[code];
    this.details = options.details;
    this.unmetConditions = options.unmetConditions;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.context = options.context;
    Error.captureStackTrace?.(this, AppError);
  }

  static isAppError(value: unknown): value is AppError {
    return value instanceof AppError;
  }
}

/**
 * Messages are human-facing and may be reworded freely. Clients switch on
 * `code`, never on these strings.
 */
function defaultMessage(code: ErrorCode): string {
  switch (code) {
    case ErrorCode.UNAUTHENTICATED:
      return 'Authentication is required.';
    case ErrorCode.FORBIDDEN:
      return 'You do not have access to this resource.';
    case ErrorCode.NOT_FOUND:
      return 'The requested resource does not exist.';
    case ErrorCode.VALIDATION_FAILED:
      return 'The request failed validation.';
    case ErrorCode.RATE_LIMITED:
      return 'Too many requests. Try again shortly.';
    case ErrorCode.INTERNAL_ERROR:
      return 'Something went wrong on our side.';
    // Uniform on purpose: never reveal whether the identifier exists, whether
    // the account is unverified, or which half of the pair was wrong.
    case ErrorCode.INVALID_CREDENTIALS:
      return 'Those credentials are not valid.';
    case ErrorCode.VERIFICATION_TOKEN_INVALID:
      return 'That link is invalid or has expired. Request a new one.';
    case ErrorCode.STEP_UP_REQUIRED:
      return 'Confirm it is you before making this change.';
    case ErrorCode.MFA_ENROLMENT_REQUIRED:
      return 'Set up two-step verification to use this role.';
    case ErrorCode.MFA_INVALID:
      return 'That verification code is not valid.';
    default:
      return humanise(code);
  }
}

function humanise(code: string): string {
  const words = code.toLowerCase().replace(/_/g, ' ');
  return `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;
}

/* Small constructors for the codes used most, so call sites stay readable. */

export const notFound = (what: string): AppError =>
  new AppError(ErrorCode.NOT_FOUND, `${what} does not exist.`);

export const forbidden = (why?: string): AppError => new AppError(ErrorCode.FORBIDDEN, why);

export const conflict = (why: string): AppError => new AppError(ErrorCode.CONFLICT, why);

export const validationFailed = (details: readonly ApiErrorDetail[]): AppError =>
  new AppError(ErrorCode.VALIDATION_FAILED, undefined, { details });

export const featureDisabled = (flag: string): AppError =>
  new AppError(ErrorCode.FEATURE_DISABLED, `This feature is not enabled.`, {
    context: { flag },
  });
