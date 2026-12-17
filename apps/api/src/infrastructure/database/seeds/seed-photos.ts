import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * One photograph of a seeded listing: the file in `photos/`, without its
 * extension, and the caption it is shown with. A re-run knows a photo it has
 * already added by its caption, so captions are unique within a listing.
 */
export interface SeedPhoto {
  readonly file: string;
  readonly caption: string;
}

/**
 * A photograph kept beside this file. Public domain, showing no person;
 * `photos/README.md` names each photographer and source. Read from disk:
 * nothing is ever fetched from another party's server (PRT-031).
 */
export function seedPhotoBytes(photo: SeedPhoto): Buffer {
  return readFileSync(join(__dirname, 'photos', `${photo.file}.jpg`));
}
