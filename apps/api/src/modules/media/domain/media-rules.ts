import { createHash, randomBytes } from 'node:crypto';
import { ImageContentType } from '@officialjwise/property-booking-contracts';
import { detectEvidenceType } from '@/modules/verification/public';

/**
 * The media rules, as pure functions. PROP-025, PROP-026, PROP-032.
 */

/** A JPEG or PNG by its bytes, whatever it is called; anything else is null. */
export function detectImageType(bytes: Buffer): ImageContentType | null {
  const detected = detectEvidenceType(bytes);
  return detected === ImageContentType.Jpeg || detected === ImageContentType.Png ? detected : null;
}

/**
 * PROP-032: the provider of a video or tour link, when the link is HTTPS to
 * an allowlisted host with no credentials and no port; otherwise null.
 */
export function linkProvider(url: string, allowlist: readonly string[]): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  return allowlist.includes(host) ? host : null;
}

/** A single-use upload token: 256 random bits, URL-safe. Only its digest is stored. */
export function newUploadToken(): string {
  return randomBytes(32).toString('base64url');
}

export function tokenDigest(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}
