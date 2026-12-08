export interface VerifiedPaymentEvent {
  readonly provider: string;
  readonly id: string;
  readonly type: 'payment.processing' | 'payment.succeeded' | 'payment.failed';
  readonly providerReference: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly occurredAt: Date;
}

export interface SignedDelivery {
  readonly raw: Buffer;
  readonly signature: string;
}

export interface PaymentGateway {
  readonly provider: string;
  createIntent(input: { bookingId: string; amountMinor: number; currency: string }): {
    providerReference: string;
  };
  verify(raw: Buffer, signature: string | undefined): boolean;
  decode(raw: Buffer): VerifiedPaymentEvent | null;
  missedDeliveries(limit: number): Promise<SignedDelivery[]>;
}

export const PAYMENT_GATEWAY = Symbol('PAYMENT_GATEWAY');
