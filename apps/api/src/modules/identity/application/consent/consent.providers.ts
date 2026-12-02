import type { Provider } from '@nestjs/common';
import { ConsentLedger } from './consent-ledger';

/** Consent decisions, appended and audited. */
export const CONSENT_PROVIDERS: Provider[] = [ConsentLedger];
