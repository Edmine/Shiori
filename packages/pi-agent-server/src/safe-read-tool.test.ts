import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createSafeReadToolDefinition,
  readImageDimensions,
  resizeImageSafeInProcess,
} from './safe-read-tool.ts';

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

describe('safe-read-tool', () => {
  let scratchDir: string;

  beforeAll(() => {
    scratchDir = mkdtempSync(join(tmpdir(), 'safe-read-tool-'));
  });

  afterAll(() => {
    if (scratchDir) rmSync(scratchDir, { recursive: true, force: true });
  });

  it('parses PNG dimensions from header without loading WASM', () => {
    const bytes = new Uint8Array(Buffer.from(TINY_PNG_BASE64, 'base64'));
    expect(readImageDimensions(bytes, 'image/png')).toEqual({ width: 1, height: 1 });
  });

  it('passes through text files unchanged', async () => {
    const textFile = join(scratchDir, 'note.txt');
    writeFileSync(textFile, 'hello shiori\nline 2\n', 'utf-8');
    const tool = createSafeReadToolDefinition(scratchDir);
    const result = await tool.execute('call-text', { path: 'note.txt' }, undefined, undefined, undefined as any);
    expect(result.content).toEqual([{ type: 'text', text: 'hello shiori\nline 2\n' }]);
  });

  it('reads small images via fast path without spawning Worker threads', async () => {
    const imgFile = join(scratchDir, 'tiny.png');
    writeFileSync(imgFile, Buffer.from(TINY_PNG_BASE64, 'base64'));
    const tool = createSafeReadToolDefinition(scratchDir);
    const result = await tool.execute('call-img', { path: 'tiny.png' }, undefined, undefined, undefined as any);
    expect(result.content.length).toBe(2);
    expect(result.content[0]).toEqual({ type: 'text', text: 'Read image file [image/png]' });
    expect(result.content[1]).toEqual({
      type: 'image',
      data: TINY_PNG_BASE64,
      mimeType: 'image/png',
    });
  });

  it('resizes oversized images in-process when dimensions exceed maxWidth/maxHeight', async () => {
    const photon = await import('@silvia-odwyer/photon-node');
    const width = 40;
    const height = 20;
    const pixels = new Uint8Array(width * height * 4);
    for (let idx = 0; idx < pixels.length; idx += 4) {
      pixels[idx] = 64;
      pixels[idx + 1] = 128;
      pixels[idx + 2] = 200;
      pixels[idx + 3] = 255;
    }
    const created = new photon.PhotonImage(pixels, width, height);
    const pngBytes = new Uint8Array(created.get_bytes());
    created.free();

    const resized = await resizeImageSafeInProcess(pngBytes, 'image/png', {
      maxWidth: 20,
      maxHeight: 20,
    });
    expect(resized).not.toBeNull();
    expect(resized!.wasResized).toBe(true);
    expect(resized!.originalWidth).toBe(40);
    expect(resized!.originalHeight).toBe(20);
    expect(resized!.width).toBe(20);
    expect(resized!.height).toBe(10);
  });

  it('handles parallel image reads safely without failing', async () => {
    const files = ['p1.png', 'p2.png', 'p3.png'];
    for (const file of files) {
      writeFileSync(join(scratchDir, file), Buffer.from(TINY_PNG_BASE64, 'base64'));
    }
    const tool = createSafeReadToolDefinition(scratchDir);
    const results = await Promise.all(
      files.map((file, idx) =>
        tool.execute(`call-p-${idx}`, { path: file }, undefined, undefined, undefined as any),
      ),
    );
    expect(results).toHaveLength(3);
    for (const result of results) {
      expect(result.content.some((block: any) => block.type === 'image')).toBe(true);
    }
  });
});
