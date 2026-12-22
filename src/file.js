// Reading what a camera wrote in a photo, and writing PNGs that print at true size and can be
// opened again with their measurements still editable.

/** Focal length in 35 mm terms from a JPEG's EXIF data, or 0. */
export function focalLength(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (v.getUint16(0) !== 0xffd8) return 0;
    for (let i = 2; v.getUint8(i) === 0xff; i += 2 + v.getUint16(i + 2)) {
      if (v.getUint8(i + 1) === 0xda) return 0;
      if (v.getUint8(i + 1) !== 0xe1 || v.getUint32(i + 4) !== 0x45786966) continue;
      const base = i + 10, little = v.getUint16(base) === 0x4949;
      const find = (at, tag) => {
        const n = v.getUint16(at, little);
        for (let k = 0; k < n; k++) if (v.getUint16(at + 2 + 12 * k, little) === tag) return at + 2 + 12 * k + 8;
        return 0;
      };
      const exif = find(base + v.getUint32(base + 4, little), 0x8769);
      const focal = exif && find(base + v.getUint32(exif, little), 0xa405);
      const mm = focal ? v.getUint16(focal, little) : 0;
      return mm >= 8 && mm <= 1000 ? mm : 0;
    }
  } catch (e) {
    if (!(e instanceof RangeError)) throw e; // cut short or malformed: carry on without it
  }
  return 0;
}

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ n >>> 1 : n >>> 1; return n; });
const crc = bytes => { let c = 0xffffffff; for (const b of bytes) c = CRC[(c ^ b) & 255] ^ c >>> 8; return (c ^ 0xffffffff) >>> 0; };

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10], KEEP = 'gvOt';
const isPng = b => SIGNATURE.every((v, i) => b[i] === v);

/** Add a chunk straight after a PNG's header. */
function addChunk(png, type, body) {
  const out = new Uint8Array(png.length + 12 + body.length), v = new DataView(out.buffer), at = 33;
  out.set(png.subarray(0, at)); v.setUint32(at, body.length);
  for (let i = 0; i < 4; i++) out[at + 4 + i] = type.charCodeAt(i);
  out.set(body, at + 8);
  v.setUint32(at + 8 + body.length, crc(out.subarray(at + 4, at + 8 + body.length)));
  out.set(png.subarray(at), at + 12 + body.length);
  return out;
}

/** Tell a PNG how big it is, so that it prints at true size. */
export function setScale(png, pixelsPerMm) {
  const body = new Uint8Array(9), v = new DataView(body.buffer);
  v.setUint32(0, Math.round(pixelsPerMm * 1000)); v.setUint32(4, Math.round(pixelsPerMm * 1000)); body[8] = 1;
  return addChunk(png, 'pHYs', body);
}

/** Tuck the measurements and the untouched photo inside a PNG that any viewer still shows. */
export function pack(png, state, photo) {
  const text = new TextEncoder().encode(JSON.stringify(state)), body = new Uint8Array(4 + text.length + photo.length);
  new DataView(body.buffer).setUint32(0, text.length);
  body.set(text, 4); body.set(photo, 4 + text.length);
  return addChunk(png, KEEP, body);
}

/** @returns { state, photo } from a PNG made by `pack`, or null */
export function unpack(png) {
  if (!isPng(png)) return null;
  const v = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let i = 8; i + 12 <= png.length;) {
    const n = v.getUint32(i);
    if (KEEP === String.fromCharCode(...png.subarray(i + 4, i + 8)) && i + 12 + n <= png.length && n > 4) {
      const k = v.getUint32(i + 8);
      if (k > n - 4) return null;
      try { return { state: JSON.parse(new TextDecoder().decode(png.subarray(i + 12, i + 12 + k))), photo: png.slice(i + 12 + k, i + 8 + n) }; } catch { return null; }
    }
    i += 12 + n;
  }
  return null;
}
