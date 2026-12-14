import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  ErrorCode,
  ImageContentType,
  MediaRejection,
  ProfileImageStatus,
} from '@officialjwise/property-booking-contracts';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import {
  FailClosedMalwareScanner,
  MalformedImageError,
  SignatureMalwareScanner,
  detectEvidenceType,
  stripImageMetadata,
  type MalwareScanner,
} from '@/modules/verification/public';

/** An image accepted for storage: checked, stripped and scanned. */
export interface AcceptedImage {
  readonly content: Buffer;
  readonly contentType: ImageContentType;
  readonly status: ProfileImageStatus;
  /** When the scan cleared it; null when no scan could. */
  readonly scannedAt: Date | null;
}

const MESSAGES: Readonly<Record<string, string>> = {
  [MediaRejection.Corrupted]: 'The file is not a well-formed image.',
  [MediaRejection.UnsupportedContent]: 'The file is not a JPEG or PNG image.',
  [MediaRejection.Infected]: 'The file did not pass the malware scan.',
};

function rejected(rule: string): AppError {
  return new AppError(ErrorCode.MEDIA_REJECTED, MESSAGES[rule], {
    details: [{ field: 'file', rule, message: MESSAGES[rule]! }],
  });
}

/**
 * Profile photos, organization logos and property gallery photos on disk, under
 * `<STORAGE_LOCAL_PATH>/private/profile-images`, or in process for the test
 * suites. Nothing here is served statically: files leave only through the
 * routes that decide who may see them.
 */
@Injectable()
export class ProfileImageFiles {
  private readonly logger = new Logger(ProfileImageFiles.name);
  private readonly root: string | null;
  private readonly memory = new Map<string, Buffer>();
  private readonly scanner: MalwareScanner;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    switch (config.storage.driver) {
      case 'memory':
        this.root = null;
        break;
      case 'local':
        this.root = resolve(config.storage.localPath, 'private', 'profile-images');
        break;
      default:
        // No object storage adapter is built: never quietly fall back to the disk.
        throw new Error(`STORAGE_DRIVER=${config.storage.driver} has no profile image adapter yet`);
    }
    this.scanner =
      config.verification.malwareScanner === 'signature_fake'
        ? new SignatureMalwareScanner()
        : new FailClosedMalwareScanner();
  }

  get maxBytes(): number {
    return this.config.profileImages.maxBytes;
  }

  /**
   * Checks the bytes are a JPEG or PNG whatever the file is called, strips
   * location and device metadata, and scans what is left. An infected file
   * is refused; a file no scanner could clear is accepted as `quarantined`,
   * which is never served.
   */
  async accept(file: Buffer, maxBytes: number = this.maxBytes): Promise<AcceptedImage> {
    if (file.length > maxBytes) {
      throw new AppError(ErrorCode.PAYLOAD_TOO_LARGE, `The image is over ${maxBytes} bytes.`);
    }
    const detected = detectEvidenceType(file);
    if (detected !== ImageContentType.Jpeg && detected !== ImageContentType.Png) {
      throw rejected(MediaRejection.UnsupportedContent);
    }
    let content: Buffer;
    try {
      content = stripImageMetadata(file, detected);
    } catch (error) {
      if (error instanceof MalformedImageError) {
        throw rejected(MediaRejection.Corrupted);
      }
      throw error;
    }
    const scan = await this.scanner.scan(content);
    if (scan.verdict === 'infected') {
      throw rejected(MediaRejection.Infected);
    }
    return scan.verdict === 'clean'
      ? {
          content,
          contentType: detected,
          status: ProfileImageStatus.Approved,
          scannedAt: new Date(),
        }
      : { content, contentType: detected, status: ProfileImageStatus.Quarantined, scannedAt: null };
  }

  /** A fresh, unguessable key: an old file is never overwritten in place. */
  newKey(
    prefix: 'user-photos' | 'org-logos' | 'property-images' | 'storefront-assets',
    ownerId: string,
  ): string {
    return `${prefix}/${ownerId}/${randomUUID()}`;
  }

  async put(key: string, content: Buffer): Promise<void> {
    if (!this.root) {
      this.memory.set(key, Buffer.from(content));
      return;
    }
    const path = this.pathOf(key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { mode: 0o600 });
  }

  async get(key: string): Promise<Buffer | null> {
    if (!this.root) {
      const content = this.memory.get(key);
      return content ? Buffer.from(content) : null;
    }
    try {
      return await readFile(this.pathOf(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw error;
    }
  }

  /**
   * Removes a file after its row is gone. Best effort: a file left behind is
   * unreachable, since only a row leads to it, and is logged.
   */
  async remove(key: string): Promise<void> {
    try {
      if (!this.root) {
        this.memory.delete(key);
        return;
      }
      await rm(this.pathOf(key), { force: true });
    } catch (error) {
      this.logger.warn(`Could not remove a replaced or deleted image file: ${String(error)}`);
    }
  }

  private pathOf(key: string): string {
    const path = resolve(this.root!, key);
    if (!path.startsWith(this.root! + sep)) {
      throw new Error('Image key escapes the image store');
    }
    return path;
  }
}
