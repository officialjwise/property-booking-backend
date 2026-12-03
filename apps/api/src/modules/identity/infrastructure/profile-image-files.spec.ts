import { ErrorCode, ProfileImageStatus } from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import type { AppConfig } from '@/config/app-config';
import { ProfileImageFiles } from './profile-image-files';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

/** A PNG with a location text chunk, carrying `pixels` as its image data. */
function png(pixels = Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk('tEXt', Buffer.from('Location\0East Legon, Accra', 'latin1')),
    chunk('IDAT', pixels),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function files(scanner: 'signature_fake' | 'fail_closed' = 'signature_fake', maxBytes = 4096) {
  return new ProfileImageFiles({
    storage: { driver: 'memory', localPath: '.local/storage' },
    verification: { malwareScanner: scanner },
    profileImages: { maxBytes },
  } as unknown as AppConfig);
}

async function refusal(work: Promise<unknown>): Promise<{ code: string; rule?: string }> {
  try {
    await work;
  } catch (error) {
    expect(error).toBeInstanceOf(AppError);
    const e = error as AppError;
    return { code: e.code, rule: e.details?.[0]?.rule };
  }
  throw new Error('expected a refusal');
}

/** Profile photos and logos: checked, stripped and scanned before anything is stored. */
describe('profile image files', () => {
  it('accepts a clean PNG, approved, with its location metadata stripped', async () => {
    const accepted = await files().accept(png());
    expect(accepted.status).toBe(ProfileImageStatus.Approved);
    expect(accepted.contentType).toBe('image/png');
    expect(accepted.scannedAt).toBeInstanceOf(Date);
    expect(accepted.content.toString('latin1')).not.toContain('East Legon');
  });

  it('judges a file by its bytes, never its name: a PDF or text is refused', async () => {
    expect(await refusal(files().accept(Buffer.from('%PDF-1.4\n%%EOF\n')))).toEqual({
      code: ErrorCode.MEDIA_REJECTED,
      rule: 'unsupported_content',
    });
    expect(await refusal(files().accept(Buffer.from('just some text')))).toEqual({
      code: ErrorCode.MEDIA_REJECTED,
      rule: 'unsupported_content',
    });
  });

  it('refuses an image that is not well formed', async () => {
    const truncated = png().subarray(0, 30);
    expect((await refusal(files().accept(truncated))).code).toBe(ErrorCode.MEDIA_REJECTED);
  });

  it('refuses a file over the configured maximum before looking at it', async () => {
    expect(await refusal(files('signature_fake', 64).accept(png()))).toEqual({
      code: ErrorCode.PAYLOAD_TOO_LARGE,
      rule: undefined,
    });
  });

  it('refuses an infected file, so nothing of it is stored', async () => {
    expect(await refusal(files().accept(png(Buffer.from(EICAR, 'latin1'))))).toEqual({
      code: ErrorCode.MEDIA_REJECTED,
      rule: 'infected',
    });
  });

  it('keeps a file no scanner could clear quarantined, never approved', async () => {
    const accepted = await files('fail_closed').accept(png());
    expect(accepted.status).toBe(ProfileImageStatus.Quarantined);
    expect(accepted.scannedAt).toBeNull();
  });

  it('stores, reads back and removes under fresh keys', async () => {
    const store = files();
    const key = store.newKey('user-photos', '0b6f3c2e-6a0e-4c8b-9a51-1f9b2b7f1a10');
    expect(key).toMatch(/^user-photos\/0b6f3c2e-[^/]+\/[0-9a-f-]{36}$/);
    expect(store.newKey('user-photos', 'x')).not.toBe(store.newKey('user-photos', 'x'));
    await store.put(key, Buffer.from('image'));
    expect((await store.get(key))?.toString()).toBe('image');
    await store.remove(key);
    expect(await store.get(key)).toBeNull();
  });
});
