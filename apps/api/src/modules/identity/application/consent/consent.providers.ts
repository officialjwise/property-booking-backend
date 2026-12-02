import type { Provider } from '@nestjs/common';
import { ConsentLedger } from './consent-ledger';
import { GetConsentStateUseCase } from './get-consent-state.use-case';
import { ListConsentRecordsUseCase } from './list-consent-records.use-case';
import { RecordConsentDecisionUseCase } from './record-consent-decision.use-case';

/** Consent decisions: appended, audited, and shown back to the person. */
export const CONSENT_PROVIDERS: Provider[] = [
  ConsentLedger,
  GetConsentStateUseCase,
  ListConsentRecordsUseCase,
  RecordConsentDecisionUseCase,
];
