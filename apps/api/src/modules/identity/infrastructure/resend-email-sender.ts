import { Logger } from '@nestjs/common';
import type { EmailMessage, EmailSender } from '../domain/ports';

export interface ResendSettings {
  readonly apiKey: string;
  /** The sender, on a domain verified with Resend. */
  readonly from: string;
  /** `https://api.resend.com`; only the adapter's tests point elsewhere. */
  readonly apiUrl: string;
  readonly timeoutMs: number;
}

/** Resend's tag values allow letters, digits, underscores and dashes only. */
const TAG_UNSAFE = /[^A-Za-z0-9_-]/g;

/**
 * Sends email through Resend's HTTP API, one `POST /emails` per message.
 *
 * No SDK: the request and the two response fields read here are written out
 * by hand, so no provider type exists anywhere but this file.
 *
 * Every failure throws, so the outbox relay retries the message and in time
 * records it as failed (MSG-016, MSG-019). The message's idempotency key goes
 * in Resend's `Idempotency-Key` header, so a redelivered event is sent once
 * within Resend's window (MSG-015).
 *
 * Never logged: the key, the address, the body (it carries one-time links),
 * and Resend's error message, which can quote the address. A failure names the
 * status and Resend's error code only.
 */
export class ResendEmailSender implements EmailSender {
  private readonly logger = new Logger('Email');

  constructor(
    private readonly settings: ResendSettings,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.settings.apiUrl.replace(/\/+$/, '')}/emails`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.settings.apiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': message.idempotencyKey,
        },
        body: JSON.stringify({
          from: this.settings.from,
          to: [message.to],
          subject: message.subject,
          html: message.html,
          text: message.text,
          tags: [{ name: 'template', value: message.template.replace(TAG_UNSAFE, '_') }],
        }),
        signal: AbortSignal.timeout(this.settings.timeoutMs),
      });
    } catch (error) {
      throw new MailProviderError(
        `Resend could not be reached for ${message.template} (${errorName(error)})`,
      );
    }

    const body = await readJson(response);
    if (!response.ok) {
      const code = typeof body?.['name'] === 'string' ? ` ${body['name']}` : '';
      throw new MailProviderError(
        `Resend refused ${message.template} with ${response.status}${code}`,
      );
    }
    const id = typeof body?.['id'] === 'string' ? ` as ${body['id']}` : '';
    this.logger.log(`sent ${message.template} to user ${message.userId}${id}`);
  }
}

/** Carries no address, body or key: its message is safe to log as it is. */
export class MailProviderError extends Error {
  override readonly name = 'MailProviderError';
}

async function readJson(response: Response): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await response.json();
    return typeof parsed === 'object' && parsed !== null
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown error';
}
