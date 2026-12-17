/**
 * Renders one email's content as HTML for mail clients, which is not web HTML.
 *
 * - Every style is inline. Several clients strip `<style>` blocks and never
 *   fetch a stylesheet.
 * - Layout is nested presentation tables with `width` attributes, because
 *   Outlook on Windows lays out with a word processor's engine that ignores
 *   most CSS box properties.
 * - No web fonts, no images and no remote resources: nothing to fetch, nothing
 *   to track, and nothing lost when a client blocks images. The button is a
 *   coloured table cell with a link in it, not a picture.
 * - Every link is also printed as text, for a client that shows no HTML and
 *   for a reader who will not press a button in an email.
 *
 * Every string that reaches the markup is escaped: a reservation's decline
 * reason, for one, is written by a host.
 */
export interface EmailContent {
  readonly subject: string;
  /** Paragraphs before the action. Plain text; never markup. */
  readonly paragraphs: readonly string[];
  /** At most one call to action per message. */
  readonly action?: EmailAction;
  /** Paragraphs after the action. */
  readonly closing?: readonly string[];
}

export interface EmailAction {
  /** The button's words, for HTML. The text version prints the address alone. */
  readonly label: string;
  readonly url: string;
}

const FONT = 'Arial, Helvetica, sans-serif';
const TEXT = '#27272a';
const MUTED = '#52525b';
const ACCENT = '#1d4ed8';
const PAGE = '#f4f4f5';
const BORDER = '#e4e4e7';
const GREETING = 'Hello,';
/** Zero-width non-joiners and non-breaking spaces: invisible, but they fill the preview. */
const PREVIEW_PADDING = '&zwnj;&nbsp;'.repeat(90);

/** The plain-text alternative, sent with every HTML message. */
export function renderEmailText(content: EmailContent): string {
  const blocks = [GREETING, ...content.paragraphs];
  if (content.action) {
    blocks.push(content.action.url);
  }
  blocks.push(...(content.closing ?? []));
  return blocks.join('\n\n');
}

export function renderEmailHtml(content: EmailContent): string {
  const body = [
    paragraph(GREETING),
    ...content.paragraphs.map(paragraph),
    ...(content.action ? actionBlock(content.action) : []),
    ...(content.closing ?? []).map(paragraph),
  ].join('\n');
  const subject = escapeHtml(content.subject);
  return [
    '<!DOCTYPE html>',
    '<html lang="en" xmlns="http://www.w3.org/1999/xhtml">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    '<meta name="x-apple-disable-message-reformatting">',
    '<meta name="color-scheme" content="light">',
    '<meta name="supported-color-schemes" content="light">',
    `<title>${subject}</title>`,
    '</head>',
    `<body style="margin:0;padding:0;background-color:${PAGE};">`,
    // The line a mail client previews beside the subject, hidden in the body,
    // then padded with invisible characters, so the preview stops there rather
    // than running on into the heading and repeating the first paragraph.
    `<div style="display:none;max-height:0;overflow:hidden;mso-hide:all;">${escapeHtml(content.paragraphs[0] ?? '')}${PREVIEW_PADDING}</div>`,
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:${PAGE};">`,
    '<tr>',
    '<td align="center" style="padding:24px 12px;">',
    `<table role="presentation" width="560" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:560px;background-color:#ffffff;border:1px solid ${BORDER};border-radius:8px;">`,
    '<tr>',
    `<td style="padding:32px 32px 8px 32px;font-family:${FONT};font-size:20px;line-height:28px;font-weight:bold;color:#18181b;">${subject}</td>`,
    '</tr>',
    '<tr>',
    `<td style="padding:8px 32px 16px 32px;font-family:${FONT};font-size:16px;line-height:24px;color:${TEXT};">`,
    body,
    '</td>',
    '</tr>',
    '</table>',
    '</td>',
    '</tr>',
    '</table>',
    '</body>',
    '</html>',
  ].join('\n');
}

function paragraph(text: string): string {
  return `<p style="margin:0 0 16px 0;">${escapeHtml(text)}</p>`;
}

function actionBlock(action: EmailAction): string[] {
  const href = escapeHtml(action.url);
  return [
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px 0;">',
    '<tr>',
    `<td align="center" bgcolor="${ACCENT}" style="border-radius:6px;background-color:${ACCENT};">`,
    `<a href="${href}" target="_blank" style="display:inline-block;padding:12px 24px;font-family:${FONT};font-size:16px;line-height:20px;font-weight:bold;color:#ffffff;text-decoration:none;border-radius:6px;">${escapeHtml(action.label)}</a>`,
    '</td>',
    '</tr>',
    '</table>',
    `<p style="margin:0 0 16px 0;font-size:14px;line-height:20px;color:${MUTED};">If the button does not work, copy this address into your browser:<br>`,
    `<a href="${href}" target="_blank" style="color:${ACCENT};word-break:break-all;">${href}</a></p>`,
  ];
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
