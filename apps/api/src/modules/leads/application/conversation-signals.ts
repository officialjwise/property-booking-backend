import type { EntityManager } from 'typeorm';

/** The channel every node serving live chat listens on (ADR-0011). */
export const CONVERSATION_CHANNEL = 'pmtp_conversations';

/**
 * What happened in a conversation, as ids alone: never a word anyone wrote.
 * A node that hears one reads the message and decides who may have it
 * against the database, then.
 */
export type ConversationSignal =
  | { readonly kind: 'message'; readonly conversationId: string; readonly messageId: string }
  | { readonly kind: 'typing'; readonly conversationId: string; readonly userId: string };

/**
 * Tells every node, once the caller's transaction commits. Nothing is heard
 * of a message that rolled back, nor of one before it can be read.
 */
export async function signalConversation(
  manager: EntityManager,
  signal: ConversationSignal,
): Promise<void> {
  await manager.query(`SELECT pg_notify($1, $2)`, [CONVERSATION_CHANNEL, JSON.stringify(signal)]);
}

/** Null for anything this application did not send. */
export function parseConversationSignal(payload: string): ConversationSignal | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const { kind, conversationId, messageId, userId } = parsed as Record<string, unknown>;
  if (typeof conversationId !== 'string') {
    return null;
  }
  if (kind === 'message' && typeof messageId === 'string') {
    return { kind, conversationId, messageId };
  }
  if (kind === 'typing' && typeof userId === 'string') {
    return { kind, conversationId, userId };
  }
  return null;
}
