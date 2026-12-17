import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import type { EmailMessage, EmailSender } from '../domain/ports';

/**
 * The launch email adapter: logs that a message was sent, never what it said.
 *
 * Message bodies carry one-time links, so the body never reaches a log. For
 * local development the message is also written to a mailbox directory under
 * `.local/`, which is how a developer clicks a verification link without a
 * mail server. That directory is never used in production.
 */
export class LogEmailSender implements EmailSender {
  private readonly logger = new Logger('Email');

  constructor(private readonly mailboxDirectory: string | null) {}

  async send(message: EmailMessage): Promise<void> {
    this.logger.log(`sent ${message.template} to user ${message.userId}`);
    if (!this.mailboxDirectory) {
      return;
    }
    await mkdir(this.mailboxDirectory, { recursive: true });
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${message.template}`;
    await writeFile(
      join(this.mailboxDirectory, `${name}.txt`),
      `To: ${message.to}\nSubject: ${message.subject}\n\n${message.text}\n`,
      { encoding: 'utf8', mode: 0o600 },
    );
    // The HTML part, to open in a browser while working on a template.
    await writeFile(join(this.mailboxDirectory, `${name}.html`), message.html, {
      encoding: 'utf8',
      mode: 0o600,
    });
  }
}

/**
 * Keeps messages in process. Selected by `MAIL_DRIVER=memory`, which the test
 * suites use to read the links they need, and which configuration refuses in
 * production.
 */
export class MemoryEmailSender implements EmailSender {
  private readonly sent: EmailMessage[] = [];

  send(message: EmailMessage): Promise<void> {
    this.sent.push(message);
    return Promise.resolve();
  }

  messages(): readonly EmailMessage[] {
    return [...this.sent];
  }

  messagesTo(address: string): readonly EmailMessage[] {
    const wanted = address.trim().toLowerCase();
    return this.sent.filter((message) => message.to.trim().toLowerCase() === wanted);
  }

  clear(): void {
    this.sent.length = 0;
  }
}
