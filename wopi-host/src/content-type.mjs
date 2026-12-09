// Minimal content-type detection. Real deployments should persist a stored MIME
// type set at upload; this maps extensions for the standalone server.

const TYPES = {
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
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.html': 'text/html',
};

export function contentTypeFor(name) {
  const dot = String(name).lastIndexOf('.');
  if (dot < 0) return 'application/octet-stream';
  return TYPES[name.slice(dot).toLowerCase()] || 'application/octet-stream';
}

/** Rename/upload sanitation: no path separators, no leading dots, bounded. */
export function sanitizeFileName(name, { maxLength = 180, defaultExtension } = {}) {
  let out = String(name ?? '').replace(/\\/g, '/');
  out = out.slice(out.lastIndexOf('/') + 1);         // strip directories
  out = out.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  out = out.replace(/^\.+/, '').replace(/\.+$/, '');
  if (!out) out = 'untitled';
  if (defaultExtension && !out.includes('.')) out += defaultExtension;
  if (out.length > maxLength) {
    const dot = out.lastIndexOf('.');
    const ext = dot > 0 ? out.slice(dot) : '';
    out = out.slice(0, maxLength - ext.length) + ext;
  }
  return out;
}
