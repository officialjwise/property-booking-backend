import type { ImageContentType } from '@officialjwise/property-booking-contracts';

/** Private object storage for media. Never a public bucket, never a public URL. */
export interface MediaStore {
  put(key: string, content: Buffer): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  remove(key: string): Promise<void>;
}
export const MEDIA_STORE = Symbol('MEDIA_STORE');

/** The malware scanner, shared with verification's port. */
export const MEDIA_SCANNER = Symbol('MEDIA_SCANNER');

export interface MediaVariant {
  readonly name: 'display';
  readonly content: Buffer;
  readonly contentType: ImageContentType;
}

/** Derives the served variants of a scanned, metadata-stripped photo. PROP-028. */
export interface VariantGenerator {
  variants(content: Buffer, contentType: ImageContentType): Promise<MediaVariant[]>;
}
export const MEDIA_VARIANT_GENERATOR = Symbol('MEDIA_VARIANT_GENERATOR');
