import { deflateSync } from 'node:zlib';

const WIDTH = 960;
const HEIGHT = 640;

/**
 * A real, viewable PNG for a seeded listing or storefront: a sky, the ground
 * and a house, in a palette chosen by `variant`. Drawn here rather than kept
 * as a file, so the repository holds no binary and no photograph of anywhere.
 */
export function seedPicture(variant: number): Buffer {
  const palette = PALETTES[variant % PALETTES.length]!;
  const rows: Buffer[] = [];
  for (let y = 0; y < HEIGHT; y += 1) {
    const row = Buffer.alloc(1 + WIDTH * 3); // filter byte 0: none
    for (let x = 0; x < WIDTH; x += 1) {
      const colour = pixel(x, y, palette);
      row[1 + x * 3] = colour[0];
      row[2 + x * 3] = colour[1];
      row[3 + x * 3] = colour[2];
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(WIDTH, 0);
  header.writeUInt32BE(HEIGHT, 4);
  header[8] = 8; // bit depth
  header[9] = 2; // truecolour
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

type Rgb = readonly [number, number, number];

interface Palette {
  readonly skyTop: Rgb;
  readonly skyBottom: Rgb;
  readonly ground: Rgb;
  readonly wall: Rgb;
  readonly roof: Rgb;
  readonly door: Rgb;
}

const PALETTES: readonly Palette[] = [
  {
    skyTop: [76, 141, 214],
    skyBottom: [190, 222, 247],
    ground: [96, 150, 72],
    wall: [239, 226, 199],
    roof: [168, 66, 48],
    door: [92, 62, 40],
  },
  {
    skyTop: [240, 140, 90],
    skyBottom: [252, 214, 160],
    ground: [120, 140, 70],
    wall: [250, 244, 232],
    roof: [70, 90, 110],
    door: [40, 70, 100],
  },
  {
    skyTop: [40, 90, 160],
    skyBottom: [150, 200, 230],
    ground: [180, 160, 110],
    wall: [214, 196, 170],
    roof: [60, 60, 60],
    door: [140, 40, 40],
  },
  {
    skyTop: [110, 170, 200],
    skyBottom: [220, 236, 240],
    ground: [70, 120, 80],
    wall: [200, 220, 230],
    roof: [30, 90, 70],
    door: [200, 150, 40],
  },
];

function pixel(x: number, y: number, palette: Palette): Rgb {
  const horizon = HEIGHT * 0.68;
  // The house: walls, a roof, a door and two windows.
  const left = WIDTH * 0.3;
  const right = WIDTH * 0.7;
  const eaves = HEIGHT * 0.42;
  const apex = HEIGHT * 0.2;
  const centre = (left + right) / 2;
  if (y >= eaves && y < horizon + 6 && x >= left && x < right) {
    const doorLeft = centre - 32;
    if (y > horizon - 110 && x >= doorLeft && x < doorLeft + 64) {
      return palette.door;
    }
    const windowTop = eaves + 40;
    const inWindowRow = y >= windowTop && y < windowTop + 70;
    const inLeftWindow = x >= left + 40 && x < left + 130;
    const inRightWindow = x >= right - 130 && x < right - 40;
    if (inWindowRow && (inLeftWindow || inRightWindow)) {
      return [180, 215, 235];
    }
    return palette.wall;
  }
  const halfWidth = ((right - left) / 2 + 30) * ((y - apex) / (eaves - apex));
  if (y >= apex && y < eaves && Math.abs(x - centre) <= halfWidth) {
    return palette.roof;
  }
  if (y >= horizon) {
    return shade(palette.ground, 1 - ((y - horizon) / (HEIGHT - horizon)) * 0.25);
  }
  return mix(palette.skyTop, palette.skyBottom, y / horizon);
}

function mix(from: Rgb, to: Rgb, amount: number): Rgb {
  return [
    Math.round(from[0] + (to[0] - from[0]) * amount),
    Math.round(from[1] + (to[1] - from[1]) * amount),
    Math.round(from[2] + (to[2] - from[2]) * amount),
  ];
}

function shade(colour: Rgb, factor: number): Rgb {
  return [
    Math.round(colour[0] * factor),
    Math.round(colour[1] * factor),
    Math.round(colour[2] * factor),
  ];
}

function chunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return c >>> 0;
});

function crc32(bytes: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
