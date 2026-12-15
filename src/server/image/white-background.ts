import sharp, { type OutputInfo } from 'sharp';

/**
 * Turns a plain white backdrop into transparency, for cover images (catalog renders and uploaded
 * photos). It only touches the background: white is removed by flood-filling inward from the image
 * border, so white parts of the model itself (a white brick, a label) stay opaque as long as they are
 * enclosed by something else. Anything that is not clearly a white-backdrop image is left alone.
 */

/** A pixel counts as backdrop white when its darkest channel is at least this. */
const WHITE_MIN = 238;
/** ...and its channels differ by no more than this, so cream and pastel pixels are kept. */
const NEUTRAL_SPREAD = 14;
/** Share of the border that must be white before the image is treated as having a white backdrop. */
const MIN_BORDER_WHITE = 0.85;
/** Share of the border that may already be transparent before the image is treated as done. */
const MAX_BORDER_TRANSPARENT = 0.5;
/** Refuse to make an image that is almost entirely white into an empty one. */
const MAX_REMOVED = 0.97;
/** Decoded pixel cap (RGBA is 4 bytes each), a guard against decompression bombs. */
const MAX_PIXELS = 50_000_000;
const ALPHA_OPAQUE_MIN = 250;

export interface ProcessedImage {
  bytes: Buffer;
  mime: 'image/webp';
  ext: 'webp';
}

function isBackdrop(data: Uint8Array, p: number): boolean {
  const r = data[p]!;
  const g = data[p + 1]!;
  const b = data[p + 2]!;
  const min = Math.min(r, g, b);
  return min >= WHITE_MIN && Math.max(r, g, b) - min <= NEUTRAL_SPREAD;
}

/**
 * Returns the image re-encoded as WebP with the white backdrop made transparent, or `null` when the
 * image has no white backdrop to remove (not white at the edges, already transparent, blank, or not
 * decodable). `null` means "keep the original bytes".
 */
export async function removeWhiteBackground(input: Uint8Array): Promise<ProcessedImage | null> {
  let raw: { data: Buffer; info: OutputInfo };
  try {
    raw = await sharp(input, { limitInputPixels: MAX_PIXELS })
      // Bake in the EXIF orientation: re-encoding drops the tag, and a sideways cover would be wrong.
      .rotate()
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
  } catch {
    return null;
  }
  const { data, info } = raw;
  const { width, height } = info;
  if (info.channels !== 4 || width < 2 || height < 2) return null;

  // Border check: mostly white means a white backdrop; mostly transparent means nothing to do.
  let border = 0;
  let white = 0;
  let clear = 0;
  const visitBorder = (x: number, y: number) => {
    const p = (y * width + x) * 4;
    border++;
    if (data[p + 3]! < ALPHA_OPAQUE_MIN) clear++;
    else if (isBackdrop(data, p)) white++;
  };
  for (let x = 0; x < width; x++) {
    visitBorder(x, 0);
    visitBorder(x, height - 1);
  }
  for (let y = 1; y < height - 1; y++) {
    visitBorder(0, y);
    visitBorder(width - 1, y);
  }
  if (clear / border > MAX_BORDER_TRANSPARENT) return null;
  if (white / border < MIN_BORDER_WHITE) return null;

  // Flood fill (4-connected) from every white border pixel through white pixels.
  const total = width * height;
  const removed = new Uint8Array(total);
  const stack = new Uint32Array(total);
  let top = 0;
  let removedCount = 0;
  const push = (i: number) => {
    if (removed[i]) return;
    const p = i * 4;
    if (data[p + 3]! < ALPHA_OPAQUE_MIN || !isBackdrop(data, p)) return;
    removed[i] = 1;
    removedCount++;
    stack[top++] = i;
  };
  for (let x = 0; x < width; x++) {
    push(x);
    push((height - 1) * width + x);
  }
  for (let y = 1; y < height - 1; y++) {
    push(y * width);
    push(y * width + width - 1);
  }
  while (top > 0) {
    const i = stack[--top]!;
    const x = i % width;
    if (x > 0) push(i - 1);
    if (x < width - 1) push(i + 1);
    if (i >= width) push(i - width);
    if (i < total - width) push(i + width);
  }
  if (removedCount / total > MAX_REMOVED) return null;

  // Feather the rim: a near-white pixel touching the backdrop is a blend of model and white, so give
  // it partial alpha and take the white back out of its color. This avoids a pale halo.
  const out = Buffer.from(data);
  for (let i = 0; i < total; i++) {
    const p = i * 4;
    if (removed[i]) {
      out[p + 3] = 0;
      continue;
    }
    // Pixels that were already see-through keep the alpha they came with.
    if (data[p + 3]! < ALPHA_OPAQUE_MIN) continue;
    // Four-way adjacency, like the fill: a diagonal touch does not connect a pixel to the backdrop,
    // so white enclosed by a one-pixel diagonal wall must not be feathered through it.
    const x = i % width;
    const touchesBackdrop =
      (x > 0 && removed[i - 1] === 1) ||
      (x < width - 1 && removed[i + 1] === 1) ||
      (i >= width && removed[i - width] === 1) ||
      (i < total - width && removed[i + width] === 1);
    if (!touchesBackdrop) continue;
    const r = data[p]!;
    const g = data[p + 1]!;
    const b = data[p + 2]!;
    const min = Math.min(r, g, b);
    if (Math.max(r, g, b) - min > NEUTRAL_SPREAD * 2 || min < 200) continue;
    const alpha = Math.max(0.05, Math.min(1, (255 - min) / (255 - 200)));
    const unmatte = (c: number) =>
      Math.max(0, Math.min(255, Math.round((c - 255 * (1 - alpha)) / alpha)));
    out[p] = unmatte(r);
    out[p + 1] = unmatte(g);
    out[p + 2] = unmatte(b);
    out[p + 3] = Math.round(alpha * 255);
  }

  try {
    const bytes = await sharp(out, { raw: { width, height, channels: 4 } })
      .webp({ quality: 92, alphaQuality: 100, effort: 4 })
      .toBuffer();
    return { bytes, mime: 'image/webp', ext: 'webp' };
  } catch {
    return null;
  }
}
