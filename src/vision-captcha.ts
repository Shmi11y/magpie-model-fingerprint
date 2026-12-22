// Crisp 5x7 bitmap digits (0-9) so we can generate a genuine PNG with zero Node/external deps.

function adler32(buf: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < buf.length; i++) {
    a = (a + buf[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

/** Wrap raw scanlines in a valid zlib stream using uncompressed stored blocks (RFC 1950/1951). */
function zlibStore(raw: Uint8Array): Uint8Array {
  const maxBlock = 65535;
  const blocks = Math.max(1, Math.ceil(raw.length / maxBlock));
  const out = new Uint8Array(2 + raw.length + blocks * 5 + 4);
  out[0] = 0x78;
  out[1] = 0x01;
  let pos = 2;
  for (let offset = 0; offset < raw.length || offset === 0; offset += maxBlock) {
    const end = Math.min(raw.length, offset + maxBlock);
    const len = end - offset;
    const isFinal = end >= raw.length ? 1 : 0;
    out[pos++] = isFinal;
    out[pos++] = len & 0xff;
    out[pos++] = (len >>> 8) & 0xff;
    const nlen = (~len) & 0xffff;
    out[pos++] = nlen & 0xff;
    out[pos++] = (nlen >>> 8) & 0xff;
    out.set(raw.subarray(offset, end), pos);
    pos += len;
    if (isFinal) break;
  }
  const sum = adler32(raw);
  out[pos++] = (sum >>> 24) & 0xff;
  out[pos++] = (sum >>> 16) & 0xff;
  out[pos++] = (sum >>> 8) & 0xff;
  out[pos++] = sum & 0xff;
  return out;
}
const FONT: Record<string, string[]> = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
};

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function writeU32BE(buf: Uint8Array, offset: number, val: number) {
  buf[offset] = (val >>> 24) & 0xff;
  buf[offset + 1] = (val >>> 16) & 0xff;
  buf[offset + 2] = (val >>> 8) & 0xff;
  buf[offset + 3] = val & 0xff;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, p) => sum + p.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return btoa(binary);
}

function pngChunk(type: string, data: Uint8Array): Uint8Array {
  const head = new Uint8Array(8);
  writeU32BE(head, 0, data.length);
  for (let i = 0; i < 4; i++) head[4 + i] = type.charCodeAt(i) & 0xff;
  const body = concatBytes([head.subarray(4), data]);
  const crc = new Uint8Array(4);
  writeU32BE(crc, 0, crc32(body));
  return concatBytes([head, data, crc]);
}

export function randomFourDigits(): string {
  const n = 1000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9000);
  return String(n);
}

/** Render a high-contrast 4-digit PNG image (base64, no data: prefix) for anti-drop vision probing. */
export function renderDigitsPngBase64(code: string): string {
  const digits = code.replace(/\D/g, '').slice(0, 6) || '4829';
  const scale = 6;
  const padX = 16;
  const padY = 14;
  const gap = 8;
  const charW = 5 * scale;
  const charH = 7 * scale;
  const width = padX * 2 + digits.length * charW + Math.max(0, digits.length - 1) * gap;
  const height = padY * 2 + charH;

  // Grayscale (color type 0, 8-bit) PNG rows: 1 filter byte + width bytes per row.
  const raw = new Uint8Array((width + 1) * height);
  raw.fill(248);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0;

  for (let di = 0; di < digits.length; di++) {
    const glyph = FONT[digits[di]] ?? FONT['0'];
    const ox = padX + di * (charW + gap);
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] !== '1') continue;
        for (let sy = 0; sy < scale; sy++) {
          const py = padY + gy * scale + sy;
          const rowStart = py * (width + 1) + 1;
          for (let sx = 0; sx < scale; sx++) {
            raw[rowStart + ox + gx * scale + sx] = 22;
          }
        }
      }
    }
  }

  const ihdr = new Uint8Array(13);
  writeU32BE(ihdr, 0, width);
  writeU32BE(ihdr, 4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // grayscale
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const compressed = zlibStore(raw);
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = concatBytes([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
  return bytesToBase64(png);
}

export function matchVisionCode(reply: string, expectedCode: string): boolean {
  const clean = reply.normalize('NFKC').trim();
  if (!expectedCode) return false;
  if (clean === expectedCode) return true;
  // Accept short direct answers like "The number is 4829." as long as the exact 4 digits appear unambiguously.
  const digits = clean.match(/\d{4}/g);
  return Boolean(digits && digits.length === 1 && digits[0] === expectedCode);
}
