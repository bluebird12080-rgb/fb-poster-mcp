import { readFile, stat } from 'fs/promises';
import { basename, extname, resolve } from 'path';

export interface LoadedImagePayload {
  name: string;
  mimeType: string;
  base64: string;
  sizeBytes: number;
}

const ALLOWED_EXT_MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB per image

function detectImageMimeFromBytes(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png';
  // GIF: 47 49 46 38
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return 'image/gif';
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x46 &&
    buf[8] === 0x57 &&
    buf[9] === 0x45 &&
    buf[10] === 0x42 &&
    buf[11] === 0x50
  ) {
    return 'image/webp';
  }
  return null;
}

/**
 * Load and validate local image files from disk for transfer to the Chrome extension.
 * Enforces extension check, size limit, and magic-byte verification so non-image files
 * can never be uploaded to Facebook.
 */
export async function loadLocalImages(
  imagePaths: string[] | undefined,
  maxImages = 10,
): Promise<LoadedImagePayload[]> {
  if (!imagePaths || imagePaths.length === 0) return [];

  if (imagePaths.length > maxImages) {
    throw new Error(`Too many images (${imagePaths.length}). Maximum allowed is ${maxImages}.`);
  }

  const loaded: LoadedImagePayload[] = [];

  for (const rawPath of imagePaths) {
    const absPath = resolve(rawPath);
    const ext = extname(absPath).toLowerCase();
    const expectedMime = ALLOWED_EXT_MIME[ext];

    if (!expectedMime) {
      throw new Error(
        `Unsupported image extension "${ext || '(none)'}" for file "${basename(absPath)}". Allowed: .jpg, .jpeg, .png, .webp, .gif`,
      );
    }

    const info = await stat(absPath).catch(() => {
      throw new Error(`Image file not found: ${absPath}`);
    });

    if (!info.isFile()) {
      throw new Error(`Path is not a file: ${absPath}`);
    }

    if (info.size === 0) {
      throw new Error(`Image file is empty: ${absPath}`);
    }

    if (info.size > MAX_IMAGE_BYTES) {
      throw new Error(
        `Image file "${basename(absPath)}" exceeds 15MB limit (${(info.size / (1024 * 1024)).toFixed(1)}MB).`,
      );
    }

    const buf = await readFile(absPath);
    const actualMime = detectImageMimeFromBytes(buf);
    if (!actualMime) {
      throw new Error(
        `File "${basename(absPath)}" failed image magic-byte validation. Refusing to upload non-image data.`,
      );
    }

    loaded.push({
      name: basename(absPath),
      mimeType: actualMime,
      base64: buf.toString('base64'),
      sizeBytes: buf.length,
    });
  }

  return loaded;
}
