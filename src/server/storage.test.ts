import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { saveCover } from './storage';

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'brick-bin-covers-'));
  process.env.DATA_DIR = dir;
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

async function png(bg: { r: number; g: number; b: number }) {
  const model = await sharp({
    create: { width: 40, height: 40, channels: 3, background: { r: 200, g: 30, b: 30 } },
  })
    .png()
    .toBuffer();
  return sharp({ create: { width: 100, height: 100, channels: 3, background: bg } })
    .composite([{ input: model, left: 30, top: 30 }])
    .png()
    .toBuffer();
}

describe('saveCover', () => {
  it('stores a white-background cover as a transparent WebP', async () => {
    const bytes = await png({ r: 255, g: 255, b: 255 });
    const rel = await saveCover(
      'h1',
      's1',
      new File([new Uint8Array(bytes)], 'c.png', { type: 'image/png' }),
    );
    expect(rel).toMatch(/^covers\/h1\/s1-[0-9a-f]{16}\.webp$/);
    const stored = await readFile(path.join(dir, rel));
    const { data, info } = await sharp(stored)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[3]).toBe(0);
    expect(data[(50 * info.width + 50) * 4 + 3]).toBe(255);
  });

  it('stores any other cover exactly as received', async () => {
    const bytes = await png({ r: 20, g: 60, b: 160 });
    const rel = await saveCover(
      'h1',
      's2',
      new File([new Uint8Array(bytes)], 'c.png', { type: 'image/png' }),
    );
    expect(rel).toMatch(/\.png$/);
    expect(Buffer.compare(await readFile(path.join(dir, rel)), bytes)).toBe(0);
  });
});
