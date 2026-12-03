import { createHash } from 'node:crypto';

/**
 * A UUID derived from its parts, the same every time: an outbox event's id
 * and a listing's id give that listing's notice for that event. A second
 * delivery of the event derives the same id and the notice writer records
 * nothing new, while each listing an event touches is still told separately.
 */
export function derivedId(...parts: readonly string[]): string {
  const hex = createHash('sha256').update(parts.join('\u0000'), 'utf8').digest('hex');
  // RFC 9562 layout: version 8 (custom), variant 10.
  const variant = ((parseInt(hex[16]!, 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
