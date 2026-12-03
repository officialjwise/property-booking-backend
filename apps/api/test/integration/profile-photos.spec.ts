import { ProfileImageStatus } from '@officialjwise/property-booking-contracts';
import { PutProfilePhotoUseCase } from '../../src/modules/identity/application/account/profile-photo.use-cases';
import { CloseAccountUseCase } from '../../src/modules/identity/application/closure/close-account.use-case';
import { ProfileImageFiles } from '../../src/modules/identity/infrastructure/profile-image-files';
import { truncateAll } from '../database-harness';
import { createActiveUser, signIn, subjectOf } from '../support/identity-flows';
import { ORIGIN, bootApplication, type ApplicationHarness } from '../support/identity-harness';

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
  chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
  chunk('IEND', Buffer.alloc(0)),
]);

/** A profile photo is personal data: replaced cleanly, and gone with the account. */
describe('profile photos: replacement, closure and the database guards', () => {
  let harness: ApplicationHarness;
  const use = <T>(type: new (...args: never[]) => T): T => harness.moduleRef.get(type);
  const rows = (userId: string) =>
    harness.dataSource.query<Array<{ storage_key: string; status: string }>>(
      `SELECT storage_key, status FROM user_photos WHERE user_id = $1`,
      [userId],
    );

  beforeAll(async () => {
    harness = await bootApplication();
  });

  beforeEach(async () => {
    await truncateAll(harness.dataSource);
  });

  afterAll(async () => {
    await harness.close();
  });

  async function signedIn(email: string) {
    const userId = await createActiveUser(harness, email);
    const { accessToken } = await signIn(harness, email);
    return { userId, subject: () => subjectOf(harness, accessToken) };
  }

  it('replaces a photo and removes the old file once the new one is committed', async () => {
    const person = await signedIn('photo-replace@example.test');
    const first = await use(PutProfilePhotoUseCase).execute(await person.subject(), PNG);
    expect(first.status).toBe(ProfileImageStatus.Approved);
    const second = await use(PutProfilePhotoUseCase).execute(await person.subject(), PNG);
    expect(second.storageKey).not.toBe(first.storageKey);
    expect(await rows(person.userId)).toEqual([
      { storage_key: second.storageKey, status: 'approved' },
    ]);
    const files = use(ProfileImageFiles);
    expect(await files.get(first.storageKey)).toBeNull();
    expect(await files.get(second.storageKey)).not.toBeNull();
  });

  it('erases the photo, row and file, when the account closes', async () => {
    const person = await signedIn('photo-close@example.test');
    const photo = await use(PutProfilePhotoUseCase).execute(await person.subject(), PNG);
    await use(CloseAccountUseCase).execute(await person.subject(), ORIGIN);
    expect(await rows(person.userId)).toEqual([]);
    expect(await use(ProfileImageFiles).get(photo.storageKey)).toBeNull();
  });

  it('refuses a photo for a closed account, and an approved photo that was never scanned', async () => {
    const person = await signedIn('photo-guards@example.test');
    const insert = (status: string, scannedAt: string | null) =>
      harness.dataSource.query(
        `INSERT INTO user_photos (user_id, status, content_type, byte_size, storage_key, uploaded_at, scanned_at)
         VALUES ($1, $2, 'image/png', 10, $3, now(), $4)`,
        [person.userId, status, `user-photos/${person.userId}/${status}`, scannedAt],
      );
    await expect(insert('approved', null)).rejects.toMatchObject({
      constraint: 'user_photos_approved_scanned',
    });
    await use(CloseAccountUseCase).execute(await person.subject(), ORIGIN);
    await expect(insert('quarantined', null)).rejects.toMatchObject({
      constraint: 'user_photos_account_open',
    });
  });
});
