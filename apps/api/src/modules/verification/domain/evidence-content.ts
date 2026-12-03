/**
 * What an uploaded file is, read from its bytes. TRU-011: the name and the
 * declared type are the uploader's claims; the first bytes of the content
 * are not. Only three types are accepted, each with an unambiguous
 * signature, so nothing is guessed.
 */
export type EvidenceContentType = 'application/pdf' | 'image/jpeg' | 'image/png';

/** 10 MiB. A scan of a document is well under it; anything larger is refused before storage. */
export const MAX_EVIDENCE_BYTES = 10 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export function detectEvidenceType(bytes: Buffer): EvidenceContentType | null {
  if (bytes.length >= 5 && bytes.subarray(0, 5).toString('latin1') === '%PDF-') {
    return 'application/pdf';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= PNG_SIGNATURE.length && bytes.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }
  return null;
}

/**
 * TRU-012: an image without its location and device metadata.
 *
 * JPEG keeps its structure and image data and loses every application
 * segment but JFIF (APP0): EXIF and XMP live in APP1, IPTC in APP13, and
 * vendors put device data in the others; comments go too. PNG keeps its
 * critical chunks and the few ancillary ones that change how pixels render,
 * and loses text, EXIF, time and everything else. A file that does not parse
 * as what its bytes claimed is refused rather than passed through.
 */
export function stripImageMetadata(bytes: Buffer, type: EvidenceContentType): Buffer {
  switch (type) {
    case 'image/jpeg':
      return stripJpeg(bytes);
    case 'image/png':
      return stripPng(bytes);
    default:
      return bytes;
  }
}

export class MalformedImageError extends Error {
  constructor(what: string) {
    super(`Not a well-formed ${what}`);
    this.name = 'MalformedImageError';
  }
}

function stripJpeg(bytes: Buffer): Buffer {
  const kept: Buffer[] = [bytes.subarray(0, 2)]; // SOI
  let offset = 2;
  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) {
      throw new MalformedImageError('JPEG');
    }
    const marker = bytes[offset + 1];
    if (marker === undefined) {
      throw new MalformedImageError('JPEG');
    }
    // Start of scan: the rest is entropy-coded image data and the end marker.
    if (marker === 0xda) {
      kept.push(bytes.subarray(offset));
      return Buffer.concat(kept);
    }
    // Markers without a length: fill, restart markers, end of image.
    if (
      marker === 0xff ||
      (marker >= 0xd0 && marker <= 0xd7) ||
      marker === 0xd9 ||
      marker === 0x01
    ) {
      kept.push(bytes.subarray(offset, offset + 2));
      offset += marker === 0xff ? 1 : 2;
      continue;
    }
    if (offset + 4 > bytes.length) {
      throw new MalformedImageError('JPEG');
    }
    const length = bytes.readUInt16BE(offset + 2);
    const end = offset + 2 + length;
    if (length < 2 || end > bytes.length) {
      throw new MalformedImageError('JPEG');
    }
    const isApplicationSegment = marker >= 0xe1 && marker <= 0xef; // APP1..APP15
    const isComment = marker === 0xfe;
    if (!isApplicationSegment && !isComment) {
      kept.push(bytes.subarray(offset, end));
    }
    offset = end;
  }
  return Buffer.concat(kept);
}

/** Chunks that change how the pixels render. Everything else ancillary is dropped. */
const PNG_KEPT_ANCILLARY = new Set(['tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD']);

function stripPng(bytes: Buffer): Buffer {
  const kept: Buffer[] = [bytes.subarray(0, 8)];
  let offset = 8;
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) {
      throw new MalformedImageError('PNG');
    }
    const length = bytes.readUInt32BE(offset);
    const type = bytes.subarray(offset + 4, offset + 8).toString('latin1');
    const end = offset + 12 + length;
    if (end > bytes.length || !/^[A-Za-z]{4}$/.test(type)) {
      throw new MalformedImageError('PNG');
    }
    // A critical chunk's type starts with an upper-case letter.
    const isCritical = type.charCodeAt(0) >= 0x41 && type.charCodeAt(0) <= 0x5a;
    if (isCritical || PNG_KEPT_ANCILLARY.has(type)) {
      kept.push(bytes.subarray(offset, end));
    }
    offset = end;
    if (type === 'IEND') {
      break;
    }
  }
  return Buffer.concat(kept);
}
