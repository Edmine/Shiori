import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createReadToolDefinition,
  formatDimensionNote,
  type ReadToolOptions,
  type ResizedImage,
} from '@earendil-works/pi-coding-agent';

const requireFromHere = createRequire(import.meta.url);
const nodeFs = requireFromHere('node:fs') as typeof import('node:fs');

const WASM_FILENAME = 'photon_rs_bg.wasm';
const DEFAULT_MAX_BYTES = 4.5 * 1024 * 1024;
const DEFAULT_MAX_WIDTH = 2000;
const DEFAULT_MAX_HEIGHT = 2000;
const DEFAULT_JPEG_QUALITY = 80;

export interface SafeImageResizeOptions {
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  jpegQuality?: number;
}

export interface ImageDimensions {
  width: number;
  height: number;
}

interface PhotonImageLike {
  get_width(): number;
  get_height(): number;
  get_raw_pixels(): Uint8Array;
  get_bytes(): Uint8Array;
  get_bytes_jpeg(quality: number): Uint8Array;
  free(): void;
}

interface PhotonModuleLike {
  PhotonImage: {
    new (pixels: Uint8Array, width: number, height: number): PhotonImageLike;
    new_from_byteslice(bytes: Uint8Array): PhotonImageLike;
  };
  SamplingFilter: {
    Lanczos3: unknown;
  };
  resize(image: PhotonImageLike, width: number, height: number, filter: unknown): PhotonImageLike;
  fliph(image: PhotonImageLike): void;
  flipv(image: PhotonImageLike): void;
}

let cachedPhotonModule: PhotonModuleLike | null = null;
let photonLoadPromise: Promise<PhotonModuleLike | null> | null = null;
let imageResizeQueue: Promise<void> = Promise.resolve();

function serializeImageWork<T>(work: () => Promise<T>): Promise<T> {
  const resultPromise = imageResizeQueue.then(work, work);
  imageResizeQueue = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}

function hasExifHeader(bytes: Uint8Array, offset: number): boolean {
  return (
    bytes[offset] === 0x45 &&
    bytes[offset + 1] === 0x78 &&
    bytes[offset + 2] === 0x69 &&
    bytes[offset + 3] === 0x66 &&
    bytes[offset + 4] === 0x00 &&
    bytes[offset + 5] === 0x00
  );
}

function readOrientationFromTiff(bytes: Uint8Array, tiffStart: number): number {
  if (tiffStart + 8 > bytes.length) return 1;
  const littleEndian = ((bytes[tiffStart]! << 8) | bytes[tiffStart + 1]!) === 0x4949;
  const read16 = (pos: number): number =>
    littleEndian ? (bytes[pos]! | (bytes[pos + 1]! << 8)) : ((bytes[pos]! << 8) | bytes[pos + 1]!);
  const read32 = (pos: number): number =>
    littleEndian
      ? (bytes[pos]! | (bytes[pos + 1]! << 8) | (bytes[pos + 2]! << 16) | (bytes[pos + 3]! << 24)) >>> 0
      : ((bytes[pos]! << 24) | (bytes[pos + 1]! << 16) | (bytes[pos + 2]! << 8) | bytes[pos + 3]!) >>> 0;

  const ifdStart = tiffStart + read32(tiffStart + 4);
  if (ifdStart + 2 > bytes.length) return 1;
  const entryCount = read16(ifdStart);
  for (let index = 0; index < entryCount; index++) {
    const entryPos = ifdStart + 2 + index * 12;
    if (entryPos + 12 > bytes.length) return 1;
    if (read16(entryPos) === 0x0112) {
      const value = read16(entryPos + 8);
      return value >= 1 && value <= 8 ? value : 1;
    }
  }
  return 1;
}

export function getExifOrientation(bytes: Uint8Array): number {
  let tiffOffset = -1;
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset < bytes.length - 1) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1]!;
      if (marker === 0xff) {
        offset++;
        continue;
      }
      if (marker === 0xe1) {
        if (offset + 10 <= bytes.length && hasExifHeader(bytes, offset + 4)) {
          tiffOffset = offset + 10;
          break;
        }
      }
      if (offset + 4 > bytes.length) break;
      const segmentLength = (bytes[offset + 2]! << 8) | bytes[offset + 3]!;
      if (segmentLength < 2) break;
      offset += 2 + segmentLength;
    }
  } else if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const chunkId = String.fromCharCode(
        bytes[offset]!,
        bytes[offset + 1]!,
        bytes[offset + 2]!,
        bytes[offset + 3]!,
      );
      const chunkSize =
        (bytes[offset + 4]! |
          (bytes[offset + 5]! << 8) |
          (bytes[offset + 6]! << 16) |
          (bytes[offset + 7]! << 24)) >>> 0;
      const dataStart = offset + 8;
      if (chunkId === 'EXIF') {
        if (dataStart + chunkSize <= bytes.length) {
          tiffOffset = chunkSize >= 6 && hasExifHeader(bytes, dataStart) ? dataStart + 6 : dataStart;
        }
        break;
      }
      offset = dataStart + chunkSize + (chunkSize % 2);
    }
  }
  return tiffOffset === -1 ? 1 : readOrientationFromTiff(bytes, tiffOffset);
}

export function readImageDimensions(bytes: Uint8Array, mimeType: string): ImageDimensions | null {
  const normalized = mimeType.split(';')[0]?.trim().toLowerCase() ?? '';

  if (
    (normalized === 'image/png' ||
      (bytes.length >= 24 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47)) &&
    bytes.length >= 24
  ) {
    const width =
      ((bytes[16]! << 24) | (bytes[17]! << 16) | (bytes[18]! << 8) | bytes[19]!) >>> 0;
    const height =
      ((bytes[20]! << 24) | (bytes[21]! << 16) | (bytes[22]! << 8) | bytes[23]!) >>> 0;
    if (width > 0 && height > 0) return { width, height };
  }

  if (
    (normalized === 'image/gif' ||
      (bytes.length >= 10 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46)) &&
    bytes.length >= 10
  ) {
    const width = bytes[6]! | (bytes[7]! << 8);
    const height = bytes[8]! | (bytes[9]! << 8);
    if (width > 0 && height > 0) return { width, height };
  }

  if (
    (normalized === 'image/jpeg' ||
      normalized === 'image/jpg' ||
      (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xd8)) &&
    bytes.length >= 4
  ) {
    let offset = 2;
    while (offset + 1 < bytes.length) {
      if (bytes[offset] !== 0xff) {
        offset++;
        continue;
      }
      while (offset < bytes.length && bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) break;
      const marker = bytes[offset]!;
      offset++;

      if (marker === 0xd9 || marker === 0xda) break;
      if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) continue;
      if (offset + 2 > bytes.length) break;

      const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
      if (segmentLength < 2 || offset + segmentLength > bytes.length) break;

      const isSofMarker =
        (marker >= 0xc0 && marker <= 0xc3) ||
        (marker >= 0xc5 && marker <= 0xc7) ||
        (marker >= 0xc9 && marker <= 0xcb) ||
        (marker >= 0xcd && marker <= 0xcf);
      if (isSofMarker && segmentLength >= 7) {
        const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
        const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
        if (width > 0 && height > 0) return { width, height };
      }

      offset += segmentLength;
    }
  }

  if (
    (normalized === 'image/webp' ||
      (bytes.length >= 12 &&
        bytes[0] === 0x52 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x46 &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42 &&
        bytes[11] === 0x50)) &&
    bytes.length >= 30
  ) {
    const chunkType = String.fromCharCode(bytes[12]!, bytes[13]!, bytes[14]!, bytes[15]!);
    if (chunkType === 'VP8X') {
      const width = 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16));
      const height = 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunkType === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = (bytes[26]! | (bytes[27]! << 8)) & 0x3fff;
      const height = (bytes[28]! | (bytes[29]! << 8)) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunkType === 'VP8L' && bytes[20] === 0x2f) {
      const bits =
        (bytes[21]! | (bytes[22]! << 8) | (bytes[23]! << 16) | (bytes[24]! << 24)) >>> 0;
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >>> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
  }

  return null;
}

function getFallbackWasmPaths(): string[] {
  const candidates: string[] = [];
  try {
    const moduleDir = path.dirname(fileURLToPath(import.meta.url));
    candidates.push(path.join(moduleDir, WASM_FILENAME));
  } catch {
    // ignore invalid import.meta.url
  }
  const execDir = path.dirname(process.execPath);
  candidates.push(
    path.join(execDir, WASM_FILENAME),
    path.join(execDir, 'photon', WASM_FILENAME),
    path.join(process.cwd(), WASM_FILENAME),
  );
  return candidates;
}

function pathOrNull(file: unknown): string | null {
  if (typeof file === 'string') return file;
  if (file instanceof URL) return fileURLToPath(file);
  return null;
}

function patchPhotonWasmRead(): () => void {
  const originalReadFileSync = nodeFs.readFileSync.bind(nodeFs);
  const fallbackPaths = getFallbackWasmPaths();
  const mutableFs = nodeFs as unknown as { readFileSync: typeof nodeFs.readFileSync };

  const patchedReadFileSync = ((...args: Parameters<typeof nodeFs.readFileSync>) => {
    const [file, options] = args;
    const resolvedPath = pathOrNull(file);
    if (resolvedPath?.endsWith(WASM_FILENAME)) {
      try {
        return originalReadFileSync(...args);
      } catch (error) {
        const err = error as { code?: string };
        if (err?.code && err.code !== 'ENOENT') {
          throw error;
        }
        for (const fallbackPath of fallbackPaths) {
          if (!nodeFs.existsSync(fallbackPath)) continue;
          if (options === undefined) {
            return originalReadFileSync(fallbackPath);
          }
          return originalReadFileSync(fallbackPath, options);
        }
        throw error;
      }
    }
    return originalReadFileSync(...args);
  }) as typeof nodeFs.readFileSync;

  try {
    mutableFs.readFileSync = patchedReadFileSync;
  } catch {
    Object.defineProperty(nodeFs, 'readFileSync', {
      value: patchedReadFileSync,
      writable: true,
      configurable: true,
    });
  }

  return () => {
    try {
      mutableFs.readFileSync = originalReadFileSync;
    } catch {
      Object.defineProperty(nodeFs, 'readFileSync', {
        value: originalReadFileSync,
        writable: true,
        configurable: true,
      });
    }
  };
}

async function loadPhotonInProcess(): Promise<PhotonModuleLike | null> {
  if (cachedPhotonModule) return cachedPhotonModule;
  if (photonLoadPromise) return photonLoadPromise;

  photonLoadPromise = (async () => {
    const restoreReadFileSync = patchPhotonWasmRead();
    try {
      const mod = (await import('@silvia-odwyer/photon-node')) as unknown as PhotonModuleLike;
      cachedPhotonModule = mod;
      return cachedPhotonModule;
    } catch {
      cachedPhotonModule = null;
      return null;
    } finally {
      restoreReadFileSync();
    }
  })();

  return photonLoadPromise;
}

function rotate90(
  photon: PhotonModuleLike,
  image: PhotonImageLike,
  dstIndex: (col: number, row: number, width: number, height: number) => number,
): PhotonImageLike {
  const width = image.get_width();
  const height = image.get_height();
  const src = image.get_raw_pixels();
  const dst = new Uint8Array(src.length);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < width; col++) {
      const srcIdx = (row * width + col) * 4;
      const dstIdx = dstIndex(col, row, width, height) * 4;
      dst[dstIdx] = src[srcIdx]!;
      dst[dstIdx + 1] = src[srcIdx + 1]!;
      dst[dstIdx + 2] = src[srcIdx + 2]!;
      dst[dstIdx + 3] = src[srcIdx + 3]!;
    }
  }
  return new photon.PhotonImage(dst, height, width);
}

function applyExifOrientationInProcess(
  photon: PhotonModuleLike,
  image: PhotonImageLike,
  originalBytes: Uint8Array,
): PhotonImageLike {
  const orientation = getExifOrientation(originalBytes);
  if (orientation === 1) return image;
  switch (orientation) {
    case 2:
      photon.fliph(image);
      return image;
    case 3:
      photon.fliph(image);
      photon.flipv(image);
      return image;
    case 4:
      photon.flipv(image);
      return image;
    case 5: {
      const rotated = rotate90(photon, image, (col, row, _w, h) => col * h + (h - 1 - row));
      photon.fliph(rotated);
      return rotated;
    }
    case 6:
      return rotate90(photon, image, (col, row, _w, h) => col * h + (h - 1 - row));
    case 7: {
      const rotated = rotate90(photon, image, (col, row, w, h) => (w - 1 - col) * h + row);
      photon.fliph(rotated);
      return rotated;
    }
    case 8:
      return rotate90(photon, image, (col, row, w, h) => (w - 1 - col) * h + row);
    default:
      return image;
  }
}

function encodeCandidate(buffer: Uint8Array, mimeType: string) {
  const data = Buffer.from(buffer).toString('base64');
  return {
    data,
    encodedSize: Buffer.byteLength(data, 'utf-8'),
    mimeType,
  };
}

export async function resizeImageSafeInProcess(
  inputBytes: Uint8Array,
  mimeType: string,
  options?: SafeImageResizeOptions,
): Promise<ResizedImage | null> {
  const maxWidth = options?.maxWidth ?? DEFAULT_MAX_WIDTH;
  const maxHeight = options?.maxHeight ?? DEFAULT_MAX_HEIGHT;
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_BYTES;
  const jpegQuality = options?.jpegQuality ?? DEFAULT_JPEG_QUALITY;
  const inputBase64Size = Math.ceil(inputBytes.byteLength / 3) * 4;

  const dimensions = readImageDimensions(inputBytes, mimeType);
  const orientation = getExifOrientation(inputBytes);
  if (
    dimensions &&
    orientation === 1 &&
    dimensions.width <= maxWidth &&
    dimensions.height <= maxHeight &&
    inputBase64Size < maxBytes
  ) {
    return {
      data: Buffer.from(inputBytes).toString('base64'),
      mimeType,
      originalWidth: dimensions.width,
      originalHeight: dimensions.height,
      width: dimensions.width,
      height: dimensions.height,
      wasResized: false,
    };
  }

  return serializeImageWork(async () => {
    const photon = await loadPhotonInProcess();
    if (!photon) {
      if (inputBase64Size < maxBytes) {
        return {
          data: Buffer.from(inputBytes).toString('base64'),
          mimeType,
          originalWidth: dimensions?.width ?? 0,
          originalHeight: dimensions?.height ?? 0,
          width: dimensions?.width ?? 0,
          height: dimensions?.height ?? 0,
          wasResized: false,
        };
      }
      return null;
    }

    let image: PhotonImageLike | undefined;
    try {
      const rawImage = photon.PhotonImage.new_from_byteslice(inputBytes);
      image = applyExifOrientationInProcess(photon, rawImage, inputBytes);
      if (image !== rawImage) {
        rawImage.free();
      }

      const originalWidth = image.get_width();
      const originalHeight = image.get_height();
      const format = mimeType.split('/')[1] ?? 'png';

      if (
        orientation === 1 &&
        originalWidth <= maxWidth &&
        originalHeight <= maxHeight &&
        inputBase64Size < maxBytes
      ) {
        return {
          data: Buffer.from(inputBytes).toString('base64'),
          mimeType: mimeType || `image/${format}`,
          originalWidth,
          originalHeight,
          width: originalWidth,
          height: originalHeight,
          wasResized: false,
        };
      }

      let targetWidth = originalWidth;
      let targetHeight = originalHeight;
      if (targetWidth > maxWidth) {
        targetHeight = Math.max(1, Math.round((targetHeight * maxWidth) / targetWidth));
        targetWidth = maxWidth;
      }
      if (targetHeight > maxHeight) {
        targetWidth = Math.max(1, Math.round((targetWidth * maxHeight) / targetHeight));
        targetHeight = maxHeight;
      }

      const qualitySteps = Array.from(new Set([jpegQuality, 85, 70, 55, 40]));
      let currentWidth = targetWidth;
      let currentHeight = targetHeight;

      const tryEncodings = (width: number, height: number) => {
        const resized = photon.resize(image!, width, height, photon.SamplingFilter.Lanczos3);
        try {
          const candidates = [encodeCandidate(resized.get_bytes(), 'image/png')];
          for (const quality of qualitySteps) {
            candidates.push(encodeCandidate(resized.get_bytes_jpeg(quality), 'image/jpeg'));
          }
          return candidates;
        } finally {
          resized.free();
        }
      };

      while (true) {
        const candidates = tryEncodings(currentWidth, currentHeight);
        for (const candidate of candidates) {
          if (candidate.encodedSize < maxBytes) {
            return {
              data: candidate.data,
              mimeType: candidate.mimeType,
              originalWidth,
              originalHeight,
              width: currentWidth,
              height: currentHeight,
              wasResized:
                currentWidth !== originalWidth ||
                currentHeight !== originalHeight ||
                orientation !== 1,
            };
          }
        }
        if (currentWidth === 1 && currentHeight === 1) break;
        const nextWidth = currentWidth === 1 ? 1 : Math.max(1, Math.floor(currentWidth * 0.75));
        const nextHeight = currentHeight === 1 ? 1 : Math.max(1, Math.floor(currentHeight * 0.75));
        if (nextWidth === currentWidth && nextHeight === currentHeight) break;
        currentWidth = nextWidth;
        currentHeight = nextHeight;
      }

      return null;
    } catch {
      if (inputBase64Size < maxBytes) {
        return {
          data: Buffer.from(inputBytes).toString('base64'),
          mimeType,
          originalWidth: dimensions?.width ?? 0,
          originalHeight: dimensions?.height ?? 0,
          width: dimensions?.width ?? 0,
          height: dimensions?.height ?? 0,
          wasResized: false,
        };
      }
      return null;
    } finally {
      image?.free();
    }
  });
}

function toStructuredReadOutput(
  content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>,
) {
  const text = content.find((block) => block.type === 'text')?.text ?? '';
  const image = content.find((block) => block.type === 'image');
  return image && image.data && image.mimeType
    ? { type: 'image' as const, data: image.data, mimeType: image.mimeType, note: text }
    : text;
}

export function createSafeReadToolDefinition(
  cwd: string,
  options?: ReadToolOptions,
): ReturnType<typeof createReadToolDefinition> {
  const shouldResize = options?.autoResizeImages ?? true;
  const fallbackResizeOptions = options?.resizeOptions as SafeImageResizeOptions | undefined;
  const baseTool = createReadToolDefinition(cwd, {
    ...options,
    autoResizeImages: false,
  });

  if (!shouldResize) {
    return baseTool;
  }

  return {
    ...baseTool,
    async execute(toolCallId, params, signal, onUpdate, ctx) {
      const result = await baseTool.execute(toolCallId, params, signal, onUpdate, ctx);
      const content = Array.isArray(result.content) ? result.content : [];
      const imageIndex = content.findIndex(
        (block: any) =>
          block &&
          block.type === 'image' &&
          typeof block.data === 'string' &&
          typeof block.mimeType === 'string',
      );
      if (imageIndex === -1) {
        return result;
      }

      const imageBlock = content[imageIndex] as { type: 'image'; data: string; mimeType: string };
      const textIndex = content.findIndex(
        (block: any) => block && block.type === 'text' && typeof block.text === 'string',
      );
      const modelResizeOptions = (ctx as any)?.model?.inputLimits?.images?.resize as
        | SafeImageResizeOptions
        | undefined;
      const resizeOptions = modelResizeOptions ?? fallbackResizeOptions;
      const inputBytes = new Uint8Array(Buffer.from(imageBlock.data, 'base64'));

      const resized = await resizeImageSafeInProcess(inputBytes, imageBlock.mimeType, resizeOptions);
      if (!resized) {
        const nextContent = content.filter((_: unknown, idx: number) => idx !== imageIndex);
        const omissionNote =
          '[Image omitted: could not be resized below the inline image size limit.]';
        if (textIndex !== -1 && nextContent[textIndex]) {
          const existingText = (nextContent[textIndex] as { type: 'text'; text: string }).text;
          nextContent[textIndex] = { type: 'text', text: `${existingText}\n${omissionNote}` };
        } else {
          nextContent.unshift({
            type: 'text',
            text: `Read image file [${imageBlock.mimeType}]\n${omissionNote}`,
          });
        }
        return {
          ...result,
          content: nextContent,
          structuredContent: toStructuredReadOutput(nextContent as any),
        };
      }

      if (!resized.wasResized && resized.mimeType === imageBlock.mimeType) {
        return result;
      }

      const nextContent = content.map((block: any, idx: number) => {
        if (idx === imageIndex) {
          return {
            type: 'image' as const,
            data: resized.data,
            mimeType: resized.mimeType,
          };
        }
        if (idx === textIndex) {
          let nextText = (block as { type: 'text'; text: string }).text;
          if (resized.mimeType !== imageBlock.mimeType) {
            nextText = nextText.replace(
              `Read image file [${imageBlock.mimeType}]`,
              `Read image file [${resized.mimeType}]`,
            );
          }
          const dimensionNote = formatDimensionNote(resized);
          if (dimensionNote && !nextText.includes(dimensionNote)) {
            nextText = `${nextText}\n${dimensionNote}`;
          }
          return { type: 'text' as const, text: nextText };
        }
        return block;
      });

      return {
        ...result,
        content: nextContent,
        structuredContent: toStructuredReadOutput(nextContent as any),
      };
    },
  };
}
