/**
 * Small, real files for evidence tests, built byte by byte so the tests say
 * exactly what each contains. Nothing here is a real person's document.
 */

/** A JPEG carrying an EXIF segment with a GPS marker, a comment, and image data after it. */
export function jpegWithLocation(): Buffer {
  const exifPayload = Buffer.from(
    'Exif\0\0GPSLatitude=5.6037;GPSLongitude=-0.1870;Model=PhoneX',
    'latin1',
  );
  const app1 = segment(0xe1, exifPayload);
  const app0 = segment(0xe0, Buffer.from('JFIF\0\x01\x01\0\0\x01\0\x01\0\0', 'latin1'));
  const comment = segment(0xfe, Buffer.from('taken at 12 Oxford Street', 'latin1'));
  const quantisation = segment(0xdb, Buffer.alloc(65, 1));
  const startOfScan = Buffer.concat([segment(0xda, Buffer.alloc(10, 2)), Buffer.alloc(32, 7)]);
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    app0,
    app1,
    comment,
    quantisation,
    startOfScan,
    Buffer.from([0xff, 0xd9]),
  ]);
}

function segment(marker: number, payload: Buffer): Buffer {
  const header = Buffer.alloc(4);
  header[0] = 0xff;
  header[1] = marker;
  header.writeUInt16BE(payload.length + 2, 2);
  return Buffer.concat([header, payload]);
}

/** A PNG with a text chunk naming a place, and an eXIf chunk. */
export function pngWithText(): Buffer {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0])),
    chunk('tEXt', Buffer.from('Location\0East Legon, Accra', 'latin1')),
    chunk('eXIf', Buffer.from('MM\0*GPS', 'latin1')),
    chunk('IDAT', Buffer.from([0x78, 0x9c, 0x63, 0, 0, 0, 2, 0, 1])),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  // The CRC is not checked by the stripper, which keeps or drops whole chunks.
  return Buffer.concat([length, Buffer.from(type, 'latin1'), data, Buffer.alloc(4)]);
}

export function pdf(text = 'Certificate of incorporation, synthetic'): Buffer {
  return Buffer.from(`%PDF-1.4\n% ${text}\n%%EOF\n`, 'latin1');
}

/** The EICAR anti-virus test file, inside an otherwise ordinary PDF. */
export function infectedPdf(): Buffer {
  return pdf('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*');
}

/** A PDF the deterministic scanner cannot scan: a rehearsed outage. */
export function unscannablePdf(): Buffer {
  return pdf('PMTP-SCANNER-UNAVAILABLE');
}
