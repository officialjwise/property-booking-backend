import type { IsoDateTime } from './branded';

/**
 * Stable, machine-readable error codes.
 *
 * A client switches on `code`, never on `message`. Messages are for humans and
 * may be reworded or translated at any time; a code is part of the contract and
 * changing one is a breaking change that needs a major version.
 */
export const ErrorCode = {
  /* ----------------------------------------------------------- transport */
  VALIDATION_FAILED: 'VALIDATION_FAILED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  METHOD_NOT_ALLOWED: 'METHOD_NOT_ALLOWED',
  CONFLICT: 'CONFLICT',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  FEATURE_DISABLED: 'FEATURE_DISABLED',

  /* --------------------------------------------------------- idempotency */
  IDEMPOTENCY_KEY_REQUIRED: 'IDEMPOTENCY_KEY_REQUIRED',
  IDEMPOTENCY_KEY_CONFLICT: 'IDEMPOTENCY_KEY_CONFLICT',
  IDEMPOTENT_REQUEST_IN_PROGRESS: 'IDEMPOTENT_REQUEST_IN_PROGRESS',
  STALE_VERSION: 'STALE_VERSION',

  /* ---------------------------------------------------------------- auth */
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  ACCOUNT_NOT_VERIFIED: 'ACCOUNT_NOT_VERIFIED',
  ACCOUNT_LOCKED: 'ACCOUNT_LOCKED',
  ACCOUNT_SUSPENDED: 'ACCOUNT_SUSPENDED',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_REUSE_DETECTED: 'TOKEN_REUSE_DETECTED',
  /**
   * `POST /auth/tokens` received no `pmtp_refresh` cookie: the request was not
   * made with `credentials: 'include'`, or the browser has none. Sign in again.
   */
  REFRESH_COOKIE_MISSING: 'REFRESH_COOKIE_MISSING',
  /**
   * A route that sets or reads the `pmtp_refresh` cookie was called by a page
   * on a site the API does not trust (ACC-024). The browser named that site in
   * `Origin`, or said `Sec-Fetch-Site: cross-site`. Call from the frontend's
   * own origin.
   */
  CROSS_SITE_REQUEST_REFUSED: 'CROSS_SITE_REQUEST_REFUSED',
  MFA_REQUIRED: 'MFA_REQUIRED',
  MFA_INVALID: 'MFA_INVALID',
  /** A platform staff role is held but cannot be used until multi-factor is in force. */
  MFA_ENROLMENT_REQUIRED: 'MFA_ENROLMENT_REQUIRED',
  STEP_UP_REQUIRED: 'STEP_UP_REQUIRED',
  /**
   * A request made while viewing the site as someone else (ADM-025, ADM-026)
   * that is not a read. Viewing as a user only looks: it never changes
   * anything, moves money, grants consent, or touches credentials or two-step
   * verification. Nothing was done.
   */
  IMPERSONATION_READ_ONLY: 'IMPERSONATION_READ_ONLY',
  /** An emailed link token that is unknown, expired, superseded or already used. One code for all four. */
  VERIFICATION_TOKEN_INVALID: 'VERIFICATION_TOKEN_INVALID',
  /** The account cannot be closed yet. `unmetConditions` lists every reason, as `AccountClosureBlocker` values. */
  ACCOUNT_CLOSURE_BLOCKED: 'ACCOUNT_CLOSURE_BLOCKED',

  /* ------------------------------------------------- organization and authority */
  ORGANIZATION_INACTIVE: 'ORGANIZATION_INACTIVE',
  /**
   * ORG-011: the change would leave an organization with no active
   * administrator, whether by removing, demoting or the last administrator
   * leaving. Promote someone else first.
   *
   * It is not needed for *platform* staff roles, where the condition is
   * unreachable rather than merely guarded: no subject may act on its own
   * account, and holding any staff role blocks account closure outright, so
   * those two rules together mean the platform cannot reach zero
   * administrators by any route that exists. An organization has no equivalent
   * protection, because its members can be removed by platform staff and by
   * each other, which is why the code exists.
   */
  LAST_ADMINISTRATOR: 'LAST_ADMINISTRATOR',
  MEMBERSHIP_REQUIRED: 'MEMBERSHIP_REQUIRED',
  /**
   * An organization invitation that is unknown, expired, revoked, already
   * accepted, or addressed to someone else. One code for all five, so an
   * invitation's existence is not revealed to anyone it was not sent to.
   */
  INVITATION_INVALID: 'INVITATION_INVALID',
  /** The organization's status does not allow this change, for example suspending a draft. */
  ORGANIZATION_STATE_INVALID: 'ORGANIZATION_STATE_INVALID',
  MANDATE_MISSING: 'MANDATE_MISSING',
  MANDATE_REVOKED: 'MANDATE_REVOKED',
  MANDATE_EXPIRED: 'MANDATE_EXPIRED',
  EXCLUSIVE_MANDATE_CONFLICT: 'EXCLUSIVE_MANDATE_CONFLICT',
  /** The mandate's status does not allow this, for example accepting one already accepted. */
  MANDATE_STATE_INVALID: 'MANDATE_STATE_INVALID',
  LICENCE_INVALID: 'LICENCE_INVALID',
  VERIFICATION_REQUIRED: 'VERIFICATION_REQUIRED',

  /* --------------------------------------------------------- verification */
  /** TRU-006: a case of the same type is already open for that subject. */
  VERIFICATION_CASE_OPEN: 'VERIFICATION_CASE_OPEN',
  /** The case's status does not allow this, for example evidence for a submitted case. */
  VERIFICATION_STATE_INVALID: 'VERIFICATION_STATE_INVALID',
  /** TRU-011: the file is not a PDF, JPEG or PNG by its content, or is malformed. */
  EVIDENCE_REJECTED: 'EVIDENCE_REJECTED',
  /** ADM-007: another member of staff holds this queue item. */
  QUEUE_ITEM_CLAIMED: 'QUEUE_ITEM_CLAIMED',
  /** TRU-030: a decision already appealed, or one that cannot be appealed. */
  APPEAL_NOT_PERMITTED: 'APPEAL_NOT_PERMITTED',

  /* ------------------------------------------------------------- listing */
  PUBLISH_GATE_FAILED: 'PUBLISH_GATE_FAILED',
  LISTING_NOT_PUBLISHED: 'LISTING_NOT_PUBLISHED',
  LISTING_STATE_INVALID: 'LISTING_STATE_INVALID',
  MEDIA_REJECTED: 'MEDIA_REJECTED',
  /** A gallery or a listing already holds the most images it may: 50. */
  MEDIA_LIMIT_REACHED: 'MEDIA_LIMIT_REACHED',

  /* ---------------------------------------------------------- storefront */
  /**
   * ADS-005: the slug is held by another organization, or was released by
   * one less than 90 days ago. The database decides, whoever asks.
   */
  STOREFRONT_SLUG_UNAVAILABLE: 'STOREFRONT_SLUG_UNAVAILABLE',
  /**
   * ADS-003, ADS-006: the content implies the platform's endorsement or an
   * affiliation, or makes a claim the content standard in force refuses.
   * `details` names each field, rule and phrase.
   */
  STOREFRONT_CLAIM_REFUSED: 'STOREFRONT_CLAIM_REFUSED',
  /** ADS-003: the asset is not a scanned asset of that kind belonging to this storefront. */
  STOREFRONT_ASSET_INVALID: 'STOREFRONT_ASSET_INVALID',
  /** The revision has already been decided or superseded. */
  STOREFRONT_REVISION_STATE_INVALID: 'STOREFRONT_REVISION_STATE_INVALID',

  /* --------------------------------------------------------- advertising */
  /** ADS-010: no rate on the card for that placement, charge unit and currency. */
  AD_PLACEMENT_NOT_PRICED: 'AD_PLACEMENT_NOT_PRICED',
  /** ADS-010, ADS-011: only a fixed price is offered. There is no auction. */
  AD_PRICING_MODEL_UNAVAILABLE: 'AD_PRICING_MODEL_UNAVAILABLE',
  /**
   * ADS-018: targeting named a protected attribute, an inferred sensitive
   * characteristic, or a person's location. `details` names each field.
   */
  AD_TARGETING_PROHIBITED: 'AD_TARGETING_PROHIBITED',
  /** The campaign has ended, and an ended campaign never changes. */
  AD_CAMPAIGN_STATE_INVALID: 'AD_CAMPAIGN_STATE_INVALID',
  /** ADS-014: a budget cannot be set below what the campaign has spent. */
  AD_BUDGET_BELOW_SPEND: 'AD_BUDGET_BELOW_SPEND',
  /**
   * ADS-017: advertising is billed through the platform's payment provider,
   * which is switched off here, so no campaign can be created.
   */
  ADVERTISING_BILLING_OFF: 'ADVERTISING_BILLING_OFF',

  /* -------------------------------------------------------- subscriptions */
  /**
   * ADS-023: a subscription is billed through the platform's payment
   * provider, which is switched off here, so nobody can subscribe.
   */
  SUBSCRIPTION_BILLING_OFF: 'SUBSCRIPTION_BILLING_OFF',
  /** The plan version is not on offer now: not yet available, or its promotion has ended. */
  SUBSCRIPTION_PLAN_NOT_OFFERED: 'SUBSCRIPTION_PLAN_NOT_OFFERED',
  /** The organization already has a subscription pending or live. */
  SUBSCRIPTION_EXISTS: 'SUBSCRIPTION_EXISTS',
  /** The change is not open to the subscription as it stands, such as undoing a cancellation after its cover. */
  SUBSCRIPTION_STATE_INVALID: 'SUBSCRIPTION_STATE_INVALID',
  /**
   * ADS-021, ADS-022: the organization's subscription does not grant what
   * the request needs now. Each of `details` names an entitlement in
   * `field`, and in `message` the route to a plan that grants it. Nothing
   * was changed.
   */
  ENTITLEMENT_REQUIRED: 'ENTITLEMENT_REQUIRED',

  /* ------------------------------------------------------------- partners */
  /**
   * PRT-005, PRT-007: the partner's key is live, but the partner may not
   * read now. `details[0].rule` says why: `suspended`, `no_contract`,
   * `contract_not_started`, `contract_ended` or `no_scope`.
   */
  PARTNER_ACCESS_REFUSED: 'PARTNER_ACCESS_REFUSED',
  /** INV-E2: a partner key was sent to a route outside the partner surface. */
  PARTNER_SURFACE_ONLY: 'PARTNER_SURFACE_ONLY',
  /** PRT-013: the partner has read its agreed volume for the day. An alert was raised. */
  PARTNER_VOLUME_EXCEEDED: 'PARTNER_VOLUME_EXCEEDED',
  /**
   * A live credential exists for the environment and integration and was
   * not named as replaced, or the credential named is not live.
   */
  PARTNER_CREDENTIAL_STATE_INVALID: 'PARTNER_CREDENTIAL_STATE_INVALID',
  /**
   * PRT-016: a referral link's signature does not match its parameters, or
   * its partner may not refer now. Nothing was recorded. `details[0].rule`
   * is `signature` or `partner`.
   */
  REFERRAL_LINK_INVALID: 'REFERRAL_LINK_INVALID',
  /** PRT-015, PRT-019: a link is issued only to a partner in force with referral terms recorded. */
  REFERRAL_TERMS_REQUIRED: 'REFERRAL_TERMS_REQUIRED',
  /**
   * PRT-017: the attribution token is unknown, claimed already or past its
   * window, or the claimant is excluded. Nothing was bound.
   */
  REFERRAL_TOKEN_INVALID: 'REFERRAL_TOKEN_INVALID',

  /* -------------------------------------------------- rates and inventory */
  UNIT_UNAVAILABLE: 'UNIT_UNAVAILABLE',
  CAPACITY_EXCEEDED: 'CAPACITY_EXCEEDED',
  RESTRICTION_VIOLATED: 'RESTRICTION_VIOLATED',
  OUTSIDE_BOOKABLE_HORIZON: 'OUTSIDE_BOOKABLE_HORIZON',
  NO_ACTIVE_RATE_PLAN: 'NO_ACTIVE_RATE_PLAN',

  /* ------------------------------------------------------------- booking */
  QUOTE_EXPIRED: 'QUOTE_EXPIRED',
  PRICE_MISMATCH: 'PRICE_MISMATCH',
  HOLD_EXPIRED: 'HOLD_EXPIRED',
  HOLD_LIMIT_REACHED: 'HOLD_LIMIT_REACHED',
  /** A requested reservation was not answered in time: it has expired and its nights are gone. */
  RESERVATION_EXPIRED: 'RESERVATION_EXPIRED',
  BOOKING_STATE_INVALID: 'BOOKING_STATE_INVALID',
  CANCELLATION_NOT_PERMITTED: 'CANCELLATION_NOT_PERMITTED',
  /** The new stay costs more than was paid; taking the difference arrives with payments. */
  AMENDMENT_REQUIRES_PAYMENT: 'AMENDMENT_REQUIRES_PAYMENT',

  /* ------------------------------------------------------------- payment */
  PAYMENT_NOT_VERIFIED: 'PAYMENT_NOT_VERIFIED',
  PAYMENT_INTENT_EXPIRED: 'PAYMENT_INTENT_EXPIRED',
  WEBHOOK_SIGNATURE_INVALID: 'WEBHOOK_SIGNATURE_INVALID',
  REFUND_EXCEEDS_CAPTURED: 'REFUND_EXCEEDS_CAPTURED',
  PAYOUT_SELF_APPROVAL: 'PAYOUT_SELF_APPROVAL',
  PAYOUT_WITHHELD: 'PAYOUT_WITHHELD',
  LEDGER_IMBALANCE: 'LEDGER_IMBALANCE',
  /** PAY-026: a posting is reversed once; a mistaken reversal is itself reversed. */
  POSTING_ALREADY_REVERSED: 'POSTING_ALREADY_REVERSED',

  /* -------------------------------------------------------- listing fees */
  /** FEE-004: no fee is in force for the listing's intent in its currency, so it cannot be invoiced. */
  LISTING_FEE_NOT_SCHEDULED: 'LISTING_FEE_NOT_SCHEDULED',
  /**
   * FEE-016, INV-B11: a fee change may not take effect at or before an
   * invoice already issued under the fee it would replace. Choose a later
   * `effectiveFrom`.
   */
  LISTING_FEE_CHANGE_TOO_EARLY: 'LISTING_FEE_CHANGE_TOO_EARLY',
  /** The listing already has an unpaid invoice for the dates it would be invoiced for now: pay that one. */
  LISTING_FEE_INVOICE_OPEN: 'LISTING_FEE_INVOICE_OPEN',
  /** The listing cannot be invoiced in its present state, or the invoice cannot be paid in its own. */
  LISTING_FEE_INVOICE_STATE_INVALID: 'LISTING_FEE_INVOICE_STATE_INVALID',
  /**
   * FEE-017: a listing fee cannot be scheduled while fee collection is switched
   * off. The schedule is append-only, so a fee scheduled then could not be
   * withdrawn, and nobody could pay it.
   */
  LISTING_FEE_COLLECTION_OFF: 'LISTING_FEE_COLLECTION_OFF',
  /** The dispute is not in a state that allows this, such as evidence for one already decided. */
  LISTING_FEE_DISPUTE_STATE_INVALID: 'LISTING_FEE_DISPUTE_STATE_INVALID',
  /** PAY-052: the reconciliation item is matched or already resolved. */
  RECONCILIATION_ITEM_NOT_OPEN: 'RECONCILIATION_ITEM_NOT_OPEN',

  /* ---------------------------------------------- enquiries, leads, offers */
  /**
   * A viewing or an offer is arranged inside the conversation an enquiry
   * opens: send an enquiry about the listing first.
   */
  ENQUIRY_REQUIRED: 'ENQUIRY_REQUIRED',
  /** LEAD-007: the lead's status does not allow this move, or the lead is closed. */
  LEAD_STATE_INVALID: 'LEAD_STATE_INVALID',
  /** LEAD-016, LEAD-017: the offer is no longer open, or it is not this side's to answer. */
  OFFER_STATE_INVALID: 'OFFER_STATE_INVALID',
  /** LEAD-023: this market does not disclose a listing's contact details, or not yet. */
  CONTACT_DISCLOSURE_NOT_PERMITTED: 'CONTACT_DISCLOSURE_NOT_PERMITTED',
  /**
   * LEAD-010, LEAD-011, TRK-010: the person cannot be given this lead or
   * viewing. `unmetConditions` lists every reason.
   */
  ASSIGNEE_NOT_ELIGIBLE: 'ASSIGNEE_NOT_ELIGIBLE',

  /* ------------------------------------------------------------- viewing */
  /** TRK-002: the viewing's status does not allow this. */
  VIEWING_STATE_INVALID: 'VIEWING_STATE_INVALID',
  /** TRK-008: an attendee is already at another viewing for part of that time. */
  ATTENDEE_UNAVAILABLE: 'ATTENDEE_UNAVAILABLE',

  /* ------------------------------------------------------------ tracking */
  TRACKING_CONSENT_REQUIRED: 'TRACKING_CONSENT_REQUIRED',
  TRACKING_SESSION_TERMINATED: 'TRACKING_SESSION_TERMINATED',
  TRACKING_NOT_PARTICIPANT: 'TRACKING_NOT_PARTICIPANT',
  TRACKING_TASK_NOT_LIVE: 'TRACKING_TASK_NOT_LIVE',

  /* ------------------------------------------------------------- partner */
  PARTNER_SCOPE_DENIED: 'PARTNER_SCOPE_DENIED',
  PARTNER_CONTRACT_INACTIVE: 'PARTNER_CONTRACT_INACTIVE',

  /* ------------------------------------------------------------ settings */
  /** ADM-032: the setting already waits for a second administrator's decision. */
  SETTING_CHANGE_PENDING: 'SETTING_CHANGE_PENDING',
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];

/** One field-level problem inside a validation failure. */
export interface ApiErrorDetail {
  /** Dotted path to the offending field, for example `guests.adults`. */
  readonly field: string;
  /** Short machine-readable reason, for example `min`, `required`, `unknown_field`. */
  readonly rule: string;
  readonly message: string;
}

/** The single error shape every non-2xx response uses. There is no other. */
export interface ApiErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly details?: readonly ApiErrorDetail[];
    /** Echoes `X-Correlation-Id`. Quote this when reporting a problem. */
    readonly correlationId: string;
    readonly timestamp: IsoDateTime;
    /**
     * Present on `PUBLISH_GATE_FAILED`, `ACCOUNT_CLOSURE_BLOCKED` and
     * `ASSIGNEE_NOT_ELIGIBLE`: every unmet condition, not just the first.
     */
    readonly unmetConditions?: readonly string[];
    /** Present on `RATE_LIMITED`: seconds until the next attempt is allowed. */
    readonly retryAfterSeconds?: number;
  };
}

export function isApiErrorBody(value: unknown): value is ApiErrorBody {
  if (typeof value !== 'object' || value === null || !('error' in value)) {
    return false;
  }
  const candidate: unknown = value.error;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    'code' in candidate &&
    'correlationId' in candidate
  );
}
