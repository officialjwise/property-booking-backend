import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';

/**
 * Per-request context, carried without threading an argument through every
 * function. Holds only identifiers: never a token, never a payload, never
 * anything that would be unsafe to appear in a log line.
 */
export interface RequestContext {
  correlationId: string;
  /**
   * The client address as Express resolves it behind the trusted proxy.
   * Recorded on audit events; never put in an ordinary log line.
   */
  sourceIp?: string;
  userId?: string;
  organizationId?: string;
  partnerId?: string;
  /** Set when a support agent is acting as a user. Always logged. */
  impersonatorId?: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithContext<T>(context: RequestContext, callback: () => T): T {
  return storage.run(context, callback);
}

export function getContext(): RequestContext | undefined {
  return storage.getStore();
}

export function getCorrelationId(): string {
  return storage.getStore()?.correlationId ?? 'no-correlation-id';
}

/**
 * Attach identity to the current context once authentication has resolved it.
 * Returns silently outside a request, so background jobs can call the same code.
 */
export function setContextIdentity(
  identity: Pick<RequestContext, 'userId' | 'organizationId' | 'partnerId' | 'impersonatorId'>,
): void {
  const current = storage.getStore();
  if (!current) {
    return;
  }
  Object.assign(current, identity);
}

export function newCorrelationId(): string {
  return randomUUID();
}
