import type { EvidenceContentType } from './evidence-content';

/**
 * Providers the verification module depends on. Each has an adapter and a
 * deterministic implementation the suites use; no provider type crosses this
 * line. Which adapters are real is stated in docs/architecture/organizations-and-trust.md.
 */

/**
 * Private object storage for evidence (TRU-009). There is no operation that
 * yields a public address: content leaves only through the module's own
 * signed, logged links.
 */
export interface EvidenceStore {
  put(key: string, content: Buffer): Promise<void>;
  /** Null when nothing is stored under the key. */
  get(key: string): Promise<Buffer | null>;
  /** Idempotent: removing what is not there succeeds. */
  remove(key: string): Promise<void>;
}
export const EVIDENCE_STORE = Symbol('EVIDENCE_STORE');

export type ScanVerdict =
  | { readonly verdict: 'clean' }
  | { readonly verdict: 'infected'; readonly signature: string }
  /** The scan could not be completed. Never read as clean (TRU-020). */
  | { readonly verdict: 'unavailable'; readonly detail: string };

/** Virus scanning (TRU-011). */
export interface MalwareScanner {
  scan(content: Buffer): Promise<ScanVerdict>;
}
export const MALWARE_SCANNER = Symbol('MALWARE_SCANNER');

/** Location and device metadata removed from images before storage (TRU-012). */
export interface ImageMetadataStripper {
  strip(content: Buffer, type: EvidenceContentType): Buffer;
}
export const IMAGE_METADATA_STRIPPER = Symbol('IMAGE_METADATA_STRIPPER');

export type LicenceLookup =
  | { readonly outcome: 'consistent' | 'inconsistent' | 'not_found'; readonly detail: string }
  | { readonly outcome: 'unavailable'; readonly detail: string };

/**
 * A licensing authority's register, consulted as an advisory pre-check
 * (TRU-008, TRU-018). Its answer never decides a case: an officer does
 * (TRU-007), and an answer that could not be obtained leaves the subject
 * unverified (TRU-020).
 */
export interface LicenceRegistry {
  lookup(query: {
    readonly market: string;
    readonly licenceNumber: string;
    readonly expiresOn: string;
  }): Promise<LicenceLookup>;
}
export const LICENCE_REGISTRY = Symbol('LICENCE_REGISTRY');
