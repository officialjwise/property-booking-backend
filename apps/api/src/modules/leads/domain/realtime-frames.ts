import type { RealtimeClientFrame, Uuid } from '@officialjwise/property-booking-contracts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

const FIELDS: Readonly<Record<RealtimeClientFrame['type'], readonly string[]>> = {
  authenticate: ['type', 'accessToken'],
  typing: ['type', 'conversationId'],
};

/**
 * One frame from a client, or null when it is not exactly one of the
 * documented shapes. An unknown field is refused, as it is in a request body.
 */
export function parseClientFrame(text: string): RealtimeClientFrame | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const { type, accessToken, conversationId } = parsed as Record<string, unknown>;
  if (type !== 'authenticate' && type !== 'typing') {
    return null;
  }
  if (Object.keys(parsed).some((key) => !FIELDS[type].includes(key))) {
    return null;
  }
  if (type === 'authenticate') {
    return typeof accessToken === 'string' && JWT.test(accessToken) ? { type, accessToken } : null;
  }
  return typeof conversationId === 'string' && UUID.test(conversationId)
    ? { type, conversationId: conversationId as Uuid }
    : null;
}
