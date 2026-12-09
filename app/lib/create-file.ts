import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Db } from 'mongodb';
import type { OfficeFile, Identity } from './access-pure';
import { newFileId, sanitizeFileName, versionStorageKey } from './access-pure';
import { audit } from './access';

const CONTENT_TYPES: Record<string, string> = {
  '.txt': 'text/plain',
  '.md': 'text/markdown',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.odt': 'application/vnd.oasis.opendocument.text',
  '.ods': 'application/vnd.oasis.opendocument.spreadsheet',
  '.odp': 'application/vnd.oasis.opendocument.presentation',
  '.pdf': 'application/pdf',
};

export const SUPPORTED_EXTENSIONS = Object.keys(CONTENT_TYPES);
export const BLANK_TEMPLATE_EXTENSIONS = new Set(['.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp', '.txt']);
export const MAX_FILE_SIZE = Number(process.env.MAX_FILE_SIZE_MB || 100) * 1024 * 1024;

function extOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot).toLowerCase() : '';
}

function safeName(name: string, fallbackExt = '.docx'): string {
  let out = sanitizeFileName(name);
  if (!extOf(out)) out += fallbackExt;
  const ext = extOf(out);
  if (!CONTENT_TYPES[ext]) { const e = new Error(`unsupported file type: ${ext || '(none)'}`); (e as Error & {status:number}).status = 415; throw e; }
  return out;
}

async function blankTemplate(ext: string): Promise<Buffer> {
  if (ext === '.txt') return Buffer.alloc(0);
  const file = path.join(process.cwd(), 'templates', `untitled${ext}`);
  return fs.readFile(file);
}

async function gridFsWrite(db: Db, key: string, bytes: Buffer, metadata: Record<string, unknown> = {}): Promise<void> {
  const { GridFSBucket } = await import('mongodb');
  const bucket = new GridFSBucket(db, { bucketName: process.env.GRIDFS_BUCKET || 'documents' });
  return new Promise((resolve, reject) => {
    const stream = bucket.openUploadStream(key, { metadata });
    stream.on('error', reject);
    stream.on('finish', () => resolve());
    stream.end(bytes);
  });
}

export async function createFileFromBuffer(
  db: Db,
  identity: Identity,
  inputName: string,
  bytes: Buffer,
  mime?: string,
): Promise<OfficeFile> {
  const name = safeName(inputName, extOf(inputName) || '.docx');
  const ext = extOf(name);
  if (bytes.length > MAX_FILE_SIZE) { const e = new Error('file too large'); (e as Error & {status:number}).status = 413; throw e; }
  if (mime === '' && bytes.length === 0) { /* ok */ }

  const fileId = newFileId();
  const now = new Date();
  const version = bytes.length > 0 ? 1 : 0;
  const storageKey = versionStorageKey(identity.tenantId, fileId, version);
  const file: OfficeFile = {
    fileId,
    tenantId: identity.tenantId,
    ownerId: identity.userId,
    name,
    mime: mime || CONTENT_TYPES[ext] || 'application/octet-stream',
    size: bytes.length,
    version,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    storageKey,
  };

  if (version === 1) await gridFsWrite(db, storageKey, bytes, { fileId, tenantId: identity.tenantId, version });

  await db.collection('files').insertOne(file);
  await audit(db, { type: 'file.create', fileId, tenantId: identity.tenantId, userId: identity.userId, name });
  return file;
}

export async function createBlankFile(db: Db, identity: Identity, requestedName: string, type = '.docx'): Promise<OfficeFile> {
  const ext = type.startsWith('.') ? type.toLowerCase() : `.${type.toLowerCase()}`;
  if (!BLANK_TEMPLATE_EXTENSIONS.has(ext)) { const e = new Error(`no blank template for ${ext}`); (e as Error & {status:number}).status = 415; throw e; }
  const base = requestedName || `Untitled${ext}`;
  const name = safeName(base, ext);
  const actualExt = extOf(name) || ext;
  const bytes = await blankTemplate(actualExt);
  const created = await createFileFromBuffer(db, identity, name, bytes);
  return created;
}
