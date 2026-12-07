import type { FastifyRequest } from 'fastify';
import '@fastify/multipart';

export interface UploadedFile {
  buffer: Buffer;
  originalname: string;
  mimetype: string;
  size: number;
  fields: Record<string, string>;
}

export async function readUpload(request: FastifyRequest): Promise<UploadedFile | null> {
  const file = await request.file();
  if (!file) return null;
  const buffer = await file.toBuffer();
  const fields: Record<string, string> = {};
  for (const [key, value] of Object.entries(file.fields)) {
    const entry = Array.isArray(value) ? value[0] : value;
    if (!entry || typeof entry !== 'object' || !('value' in entry)) continue;
    if (typeof entry.value === 'string') fields[key] = entry.value;
  }
  return {
    buffer,
    originalname: file.filename,
    mimetype: file.mimetype,
    size: buffer.length,
    fields,
  };
}
