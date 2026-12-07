import type { UploadedFile } from '../../http/upload.js';
import { DomainError } from '../../shared-kernel/domain-error.js';
import { ErrorCode } from '../../shared/errors.js';

export interface ValidatedGameImage {
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  base64: string;
  sizeBytes: number;
}

export function validateGameImage(file: UploadedFile): ValidatedGameImage {
  if (!file.buffer || file.size <= 0) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Image file is empty', 400);
  }

  if (file.size > 2_000_000) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Image file size exceeds maximum limit of 2,000,000 bytes',
      400,
    );
  }

  const buf = file.buffer;
  if (buf.length < 16) {
    throw new DomainError(ErrorCode.VALIDATION_ERROR, 'Invalid image data', 400);
  }

  // Detect MIME type via magic bytes
  let detectedMime: 'image/jpeg' | 'image/png' | 'image/webp' | null = null;

  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    detectedMime = 'image/jpeg';
  } else if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    detectedMime = 'image/png';
  } else if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    detectedMime = 'image/webp';
  }

  if (!detectedMime) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      'Unsupported image type. Only JPEG, PNG, and WebP are allowed.',
      400,
    );
  }

  // Check declared MIME against detected
  const normalizedDeclared = file.mimetype.toLowerCase();
  if (
    (detectedMime === 'image/jpeg' &&
      normalizedDeclared !== 'image/jpeg' &&
      normalizedDeclared !== 'image/jpg') ||
    (detectedMime === 'image/png' && normalizedDeclared !== 'image/png') ||
    (detectedMime === 'image/webp' && normalizedDeclared !== 'image/webp')
  ) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      `Declared MIME type (${file.mimetype}) does not match detected image format (${detectedMime})`,
      400,
    );
  }

  // Header dimensions extraction
  const { width, height } = parseDimensions(buf, detectedMime);

  if (width < 1 || width > 4096 || height < 1 || height > 4096) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      `Image dimensions (${width}x${height}) must be between 1 and 4096 pixels`,
      400,
    );
  }

  return {
    mimeType: detectedMime,
    base64: buf.toString('base64'),
    sizeBytes: file.size,
  };
}

function parseDimensions(
  buf: Buffer,
  mime: 'image/jpeg' | 'image/png' | 'image/webp',
): { width: number; height: number } {
  try {
    if (mime === 'image/png') {
      if (buf.length < 24) throw new Error('PNG too short');
      const width = buf.readUInt32BE(16);
      const height = buf.readUInt32BE(20);
      return { width, height };
    }

    if (mime === 'image/jpeg') {
      let offset = 2;
      while (offset < buf.length) {
        if (buf[offset] !== 0xff) break;
        while (offset < buf.length && buf[offset] === 0xff) offset++;
        if (offset >= buf.length) break;

        const marker = buf[offset++];
        if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS

        if (offset + 2 > buf.length) break;
        const len = buf.readUInt16BE(offset);

        // SOF markers
        if (
          marker === 0xc0 ||
          marker === 0xc1 ||
          marker === 0xc2 ||
          marker === 0xc3 ||
          marker === 0xc5 ||
          marker === 0xc6 ||
          marker === 0xc7 ||
          marker === 0xc9 ||
          marker === 0xca ||
          marker === 0xcb ||
          marker === 0xcd ||
          marker === 0xce ||
          marker === 0xcf
        ) {
          if (offset + 7 > buf.length) break;
          const height = buf.readUInt16BE(offset + 3);
          const width = buf.readUInt16BE(offset + 5);
          return { width, height };
        }
        offset += len;
      }
      throw new Error('Could not find SOF marker in JPEG');
    }

    if (mime === 'image/webp') {
      const type = buf.subarray(12, 16).toString('ascii');
      if (type === 'VP8 ') {
        if (buf.length < 30) throw new Error('VP8 chunk too short');
        const width = buf.readUInt16LE(26) & 0x3fff;
        const height = buf.readUInt16LE(28) & 0x3fff;
        return { width, height };
      }
      if (type === 'VP8L') {
        if (buf.length < 25) throw new Error('VP8L chunk too short');
        const b0 = buf[21]!;
        const b1 = buf[22]!;
        const b2 = buf[23]!;
        const b3 = buf[24]!;
        const width = 1 + (((b1 & 0x3f) << 8) | b0);
        const height = 1 + (((b3 & 0x0f) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
        return { width, height };
      }
      if (type === 'VP8X') {
        if (buf.length < 30) throw new Error('VP8X chunk too short');
        const width = 1 + buf.readUIntLE(24, 3);
        const height = 1 + buf.readUIntLE(27, 3);
        return { width, height };
      }
    }
  } catch (err) {
    throw new DomainError(
      ErrorCode.VALIDATION_ERROR,
      `Failed to parse image header dimensions: ${err instanceof Error ? err.message : String(err)}`,
      400,
    );
  }

  throw new DomainError(
    ErrorCode.VALIDATION_ERROR,
    'Failed to read valid dimensions from image header',
    400,
  );
}
