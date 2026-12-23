export interface CompressResult {
  file: File;
  originalBytes: number;
  compressedBytes: number;
  wasCompressed: boolean;
}

const DEFAULT_MAX_DIM = 1600;
const DEFAULT_QUALITY = 0.86;
const SKIP_UNDER_BYTES = 450 * 1024; // Leave already-small photos untouched

function loadImageElement(file: Blob): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = (err) => {
      URL.revokeObjectURL(url);
      reject(err);
    };
    img.src = url;
  });
}

/**
 * Always re-encode an image through an HTML <canvas> to drop all EXIF/IPTC/XMP
 * metadata segments (camera model, serial, GPS, timestamps) before storage upload.
 */
export async function stripExifToJpeg(
  file: Blob,
  maxDim: number = DEFAULT_MAX_DIM,
  quality: number = 0.85
): Promise<Blob> {
  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanupBitmap: (() => void) | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file);
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      cleanupBitmap = () => bitmap.close();
    } else {
      const img = await loadImageElement(file);
      width = img.naturalWidth;
      height = img.naturalHeight;
      drawSource = img;
    }

    const scale = Math.min(1, maxDim / Math.max(width, height, 1));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    ctx.drawImage(drawSource, 0, 0, canvas.width, canvas.height);

    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (b) => (b ? resolve(b) : reject(new Error('Image re-encode failed'))),
        'image/jpeg',
        quality
      )
    );
  } finally {
    cleanupBitmap?.();
  }
}

function toJpegFileName(name: string): string {
  const base = name.replace(/\.[^.]+$/, '') || 'sapling';
  return `${base}.jpg`;
}

/**
 * Downscale large camera photos on the client (max 1600px JPEG) AFTER exifr
 * has extracted GPS headers. Cuts 4G upload & IndexedDB storage size by ~80-90%
 * while staying 2x above cv_engine.py's 800px Laplacian blur width.
 */
export async function compressPhoto(
  input: File,
  maxDim: number = DEFAULT_MAX_DIM,
  quality: number = DEFAULT_QUALITY
): Promise<CompressResult> {
  const originalBytes = input.size;

  if (!input.type.startsWith('image/') || originalBytes <= SKIP_UNDER_BYTES) {
    return {
      file: input,
      originalBytes,
      compressedBytes: originalBytes,
      wasCompressed: false,
    };
  }

  let width = 0;
  let height = 0;
  let drawSource: CanvasImageSource;
  let cleanupBitmap: (() => void) | null = null;

  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(input);
      width = bitmap.width;
      height = bitmap.height;
      drawSource = bitmap;
      cleanupBitmap = () => bitmap.close();
    } else {
      const img = await loadImageElement(input);
      width = img.naturalWidth;
      height = img.naturalHeight;
      drawSource = img;
    }

    const largest = Math.max(width, height);
    const scale = largest > maxDim ? maxDim / largest : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return { file: input, originalBytes, compressedBytes: originalBytes, wasCompressed: false };
    }

    ctx.drawImage(drawSource, 0, 0, targetW, targetH);

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/jpeg', quality)
    );

    if (!blob || blob.size >= originalBytes) {
      return { file: input, originalBytes, compressedBytes: originalBytes, wasCompressed: false };
    }

    const compressedFile = new File([blob], toJpegFileName(input.name), {
      type: 'image/jpeg',
      lastModified: input.lastModified,
    });

    return {
      file: compressedFile,
      originalBytes,
      compressedBytes: compressedFile.size,
      wasCompressed: true,
    };
  } catch {
    // Graceful fallback: never block a field upload if browser canvas fails
    return {
      file: input,
      originalBytes,
      compressedBytes: originalBytes,
      wasCompressed: false,
    };
  } finally {
    cleanupBitmap?.();
  }
}
