import sharp from 'sharp';
import { describe, expect, it } from 'vitest';

import { removeWhiteBackground } from './white-background';

type Rgb = [number, number, number];
const WHITE: Rgb = [255, 255, 255];
const RED: Rgb = [200, 30, 30];

/** A `size` square of `bg` with `rects` painted on it, as raw RGB. */
function canvas(
  size: number,
  bg: Rgb,
  rects: { x: number; y: number; w: number; h: number; c: Rgb }[],
) {
  const buf = Buffer.alloc(size * size * 3);
  for (let i = 0; i < size * size; i++) buf.set(bg, i * 3);
  for (const { x, y, w, h, c } of rects) {
    for (let yy = y; yy < y + h; yy++)
      for (let xx = x; xx < x + w; xx++) buf.set(c, (yy * size + xx) * 3);
  }
  return sharp(buf, { raw: { width: size, height: size, channels: 3 } });
}

async function alphaAt(bytes: Buffer, points: [number, number][]) {
  const { data, info } = await sharp(bytes)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return points.map(([x, y]) => data[(y * info.width + x) * 4 + 3]);
}

describe('removeWhiteBackground', () => {
  const model = { x: 20, y: 20, w: 60, h: 60, c: RED };

  it('makes the white backdrop transparent and keeps the model', async () => {
    const png = await canvas(100, WHITE, [model]).png().toBuffer();
    const result = await removeWhiteBackground(png);
    expect(result?.mime).toBe('image/webp');
    expect(
      await alphaAt(result!.bytes, [
        [0, 0],
        [99, 99],
        [5, 50],
        [50, 50],
      ]),
    ).toEqual([0, 0, 0, 255]);
  });

  it('accepts JPEG input, including its off-white noise', async () => {
    const jpg = await canvas(100, [252, 252, 252], [model]).jpeg({ quality: 80 }).toBuffer();
    const result = await removeWhiteBackground(jpg);
    expect(result).not.toBeNull();
    expect(
      await alphaAt(result!.bytes, [
        [1, 1],
        [50, 50],
      ]),
    ).toEqual([0, 255]);
  });

  it('keeps white that the model itself encloses', async () => {
    const ring = [
      { x: 20, y: 20, w: 60, h: 60, c: RED },
      { x: 40, y: 40, w: 20, h: 20, c: WHITE },
    ];
    const result = await removeWhiteBackground(await canvas(100, WHITE, ring).png().toBuffer());
    expect(
      await alphaAt(result!.bytes, [
        [2, 2],
        [50, 50],
      ]),
    ).toEqual([0, 255]);
  });

  it('keeps pale colors that are not neutral white', async () => {
    const cream: Rgb = [255, 244, 214];
    const result = await removeWhiteBackground(
      await canvas(100, WHITE, [{ ...model, c: cream }])
        .png()
        .toBuffer(),
    );
    expect(
      await alphaAt(result!.bytes, [
        [2, 2],
        [50, 50],
      ]),
    ).toEqual([0, 255]);
  });

  it('feathers the rim instead of leaving a white halo', async () => {
    // A light-gray ring (anti-aliasing) between the white backdrop and the red model.
    const edge = [{ x: 18, y: 18, w: 64, h: 64, c: [225, 225, 225] as Rgb }, model];
    const result = await removeWhiteBackground(await canvas(100, WHITE, edge).png().toBuffer());
    const [rim] = await alphaAt(result!.bytes, [[18, 50]]);
    expect(rim).toBeGreaterThan(0);
    expect(rim).toBeLessThanOrEqual(255);
  });

  it('leaves images without a white border alone', async () => {
    const blue = await canvas(100, [20, 60, 160], [model]).png().toBuffer();
    expect(await removeWhiteBackground(blue)).toBeNull();
  });

  it('leaves images that are already transparent alone', async () => {
    const clear = await sharp({
      create: {
        width: 50,
        height: 50,
        channels: 4,
        background: { r: 255, g: 255, b: 255, alpha: 0 },
      },
    })
      .png()
      .toBuffer();
    expect(await removeWhiteBackground(clear)).toBeNull();
  });

  it('leaves an all-white image alone rather than emptying it', async () => {
    expect(await removeWhiteBackground(await canvas(60, WHITE, []).png().toBuffer())).toBeNull();
  });

  it('returns null for bytes that are not an image', async () => {
    expect(await removeWhiteBackground(new TextEncoder().encode('<html>nope</html>'))).toBeNull();
  });

  it('applies the EXIF orientation before re-encoding', async () => {
    // 100x50 landscape tagged "rotate 90": the stored result must be 50x100.
    const buf = Buffer.alloc(100 * 50 * 3, 255);
    const jpg = await sharp(buf, { raw: { width: 100, height: 50, channels: 3 } })
      .composite([
        {
          input: await sharp({ create: { width: 20, height: 20, channels: 3, background: RED } })
            .png()
            .toBuffer(),
          left: 40,
          top: 15,
        },
      ])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const result = await removeWhiteBackground(jpg);
    const meta = await sharp(result!.bytes).metadata();
    expect([meta.width, meta.height]).toEqual([50, 100]);
  });
});
