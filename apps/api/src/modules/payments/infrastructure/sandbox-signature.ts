import { createHmac, timingSafeEqual } from 'node:crypto';

function digest(raw: Buffer, timestamp: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(timestamp).update('.').update(raw).digest();
}

export function sandboxSignature(raw: Buffer, nowMs: number, secret: string): string {
  const seconds = String(Math.floor(nowMs / 1000));
  return `t=${seconds},v1=${digest(raw, seconds, secret).toString('hex')}`;
}

export function verifiesSandboxSignature(
  raw: Buffer,
  signature: string | undefined,
  nowMs: number,
  secret: string,
): boolean {
  const parts = /^t=(\d{10}),v1=([0-9a-f]{64})$/.exec(signature ?? '');
  if (!parts || Math.abs(Math.floor(nowMs / 1000) - Number(parts[1])) > 300) return false;
  return timingSafeEqual(digest(raw, parts[1]!, secret), Buffer.from(parts[2]!, 'hex'));
}
