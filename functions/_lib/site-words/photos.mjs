/**
 * Site words + photos: what a photo upload must be. The browser shrinks and re-encodes every photo
 * (longest side at most 2000 px, WebP or else JPEG), which drops the camera's EXIF and GPS. The server
 * trusts none of that: it reads the file's own first bytes, so only a real JPEG, PNG or WebP passes
 * (an SVG, HTML or anything renamed .jpg is refused), refuses one that still carries EXIF or XMP, one
 * over MAX_PHOTO_BYTES and one whose longest side is over MAX_SIDE.
 */
export const MAX_PHOTO_BYTES = 4 * 1024 * 1024;
export const MAX_SIDE = 2000;
export const RIGHTS_TEXT = 'I own this photo or have permission to use it, and everyone shown agreed.';

const u16be = (b, i) => (b[i] << 8) | b[i + 1];
const u32be = (b, i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u24le = (b, i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const ascii = (b, i, n) => String.fromCharCode(...b.subarray(i, i + n));

function jpeg(b) {
  let i = 2; let width = 0; let height = 0; let meta = false;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xd8 || (m >= 0xd0 && m <= 0xd7) || m === 0x01 || m === 0xff) { i += m === 0xff ? 1 : 2; continue; }
    if (m === 0xda || m === 0xd9) break;
    const len = u16be(b, i + 2);
    if (len < 2 || i + 2 + len > b.length) return null;
    if (m === 0xe1) { const head = ascii(b, i + 4, Math.min(29, len - 2)); if (head.startsWith('Exif') || head.startsWith('http://ns.adobe.com/xap')) meta = true; }
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { height = u16be(b, i + 5); width = u16be(b, i + 7); }
    i += 2 + len;
  }
  return width && height ? { mime: 'image/jpeg', ext: 'jpg', width, height, meta } : null;
}
function png(b) {
  if (b.length < 33 || ascii(b, 12, 4) !== 'IHDR') return null;
  let meta = false; let i = 8;
  while (i + 8 <= b.length) {
    const len = u32be(b, i); const type = ascii(b, i + 4, 4);
    if (type === 'eXIf') meta = true;
    if (type === 'iTXt' && ascii(b, i + 8, Math.min(17, len)) === 'XML:com.adobe.xmp') meta = true;
    if (type === 'IEND') break;
    i += 12 + len;
  }
  return { mime: 'image/png', ext: 'png', width: u32be(b, 16), height: u32be(b, 20), meta };
}
function webp(b) {
  let i = 12; let width = 0; let height = 0; let meta = false;
  while (i + 8 <= b.length) {
    const type = ascii(b, i, 4); const len = b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24);
    const d = i + 8;
    if (type === 'VP8X') { if (b[d] & 0x0c) meta = true; width = u24le(b, d + 4) + 1; height = u24le(b, d + 7) + 1; }
    else if (type === 'VP8 ' && !width) { width = (b[d + 6] | (b[d + 7] << 8)) & 0x3fff; height = (b[d + 8] | (b[d + 9] << 8)) & 0x3fff; }
    else if (type === 'VP8L' && !width) { const v = b[d + 1] | (b[d + 2] << 8) | (b[d + 3] << 16) | (b[d + 4] << 24); width = (v & 0x3fff) + 1; height = ((v >>> 14) & 0x3fff) + 1; }
    else if (type === 'EXIF' || type === 'XMP ') meta = true;
    if (len < 0) return null;
    i = d + len + (len & 1);
  }
  return width && height ? { mime: 'image/webp', ext: 'webp', width, height, meta } : null;
}

/** { ok: true, mime, ext, width, height } or { ok: false, error } (not_a_photo | has_metadata | too_big | too_large_side). */
export function checkPhoto(bytes) {
  const b = new Uint8Array(bytes);
  if (b.length > MAX_PHOTO_BYTES) return { ok: false, error: 'too_big' };
  let info = null;
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) info = jpeg(b);
  else if (b.length > 8 && b[0] === 0x89 && ascii(b, 1, 3) === 'PNG' && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) info = png(b);
  else if (b.length > 16 && ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WEBP') info = webp(b);
  if (!info) return { ok: false, error: 'not_a_photo' };
  if (info.meta) return { ok: false, error: 'has_metadata' };
  if (Math.max(info.width, info.height) > MAX_SIDE) return { ok: false, error: 'too_large_side' };
  return { ok: true, ...info };
}
