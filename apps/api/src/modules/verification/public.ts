/**
 * The verification module's public surface: a subject's verification status
 * as level, status, validity and a reference (TRU-015), the registry other
 * modules describe their subjects through, and the events they react to.
 *
 * Deliberately absent: the evidence entity, the evidence store, the signed
 * link, and anything that reads or returns evidence. No other module, and so
 * no public, partner, search or analytics surface, can reach evidence
 * through this file (TRU-014, INV-D7); the module boundary lint rule refuses
 * every other route in.
 */
export { VerificationModule } from './verification.module';
export {
  VerificationQueries,
  ApprovalEnder,
  summarise,
  type VerificationState,
} from './application/verification-queries';
export {
  VERIFICATION_AGGREGATE,
  VerificationEvent,
  VerificationSubjectRegistry,
  type ResolvedSubject,
  type SubjectResolver,
  type VerificationApprovalEndedPayload,
  type VerificationCasePayload,
  type VerificationDecidedPayload,
} from './application/verification-support';
export { verificationWaiting } from './application/verification-waiting';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata. Every one is organization-owned
// or platform-owned and reachable only as the lint rule allows.
export { VERIFICATION_ENTITIES } from './infrastructure/verification.entities';
// File handling any module receiving uploads reuses: content detected by its
// bytes, image metadata stripped in process, and the malware scanner port with
// its adapters. Stateless; media (PROP-026, PROP-027) shares them.
export {
  detectEvidenceType,
  stripImageMetadata,
  MalformedImageError,
} from './domain/evidence-content';
export type { MalwareScanner, ScanVerdict } from './domain/ports';
export { FailClosedMalwareScanner, SignatureMalwareScanner } from './infrastructure/adapters';
