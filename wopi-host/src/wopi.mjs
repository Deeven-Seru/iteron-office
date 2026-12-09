// WOPI host core — CheckFileInfo / GetFile / PutFile / locks / rename / delete /
// put-relative. Framework-free; `server.mjs` wires it to Node's http server.
//
// Matches upstream coolwsd shapes:
//   PutFile   → POST /wopi/files/{id}/contents  X-WOPI-Override: PUT
//   Lock ops  → POST /wopi/files/{id}           X-WOPI-Override: ...
// Proof key verification runs BEFORE any body handling. 

import { verifyProof, ProofError } from './proof.mjs';
import { verifyJwt, TokenError } from './tokens.mjs';
import { sanitizeFileName } from './content-type.mjs';

const LOCK_TTL_DEFAULT_MS = 30 * 60_000;
const MAX_FILE_SIZE_DEFAULT = 100 * 1024 * 1024;
const PROOF_MAX_AGE_DEFAULT_MS = 5 * 60_000;

export class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.headers = headers;
  }
}

function firstHeader(value) {
  if (Array.isArray(value)) return value[0];
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim();
}

function header(req, name) {
  const headers = req.headers || {};
  const lower = name.toLowerCase();
  const value = headers[lower] ?? headers[name] ?? headers[name.toLowerCase()];
  return typeof value === 'string' ? value : firstHeader(value);
}

function jsonResponse(status, obj, headers = {}) {
  return {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    body: Buffer.from(JSON.stringify(obj)),
  };
}

function emptyResponse(status, headers = {}) { return { status, headers, body: Buffer.alloc(0) }; }

function errorResponse(status, message, headers = {}) { return jsonResponse(status, { error: message }, headers); }

export function requestPublicUrl(req, { trustProxy = true } = {}) {
  const proto = (trustProxy && firstHeader(header(req, 'x-forwarded-proto'))) || req.protocol || 'http';
  const host = (trustProxy && firstHeader(header(req, 'x-forwarded-host'))) || header(req, 'host') || 'localhost';
  let target = req.originalUrl || req.url || req.rawUrl || req.path || '/';
  if (!target.startsWith('/')) {
    // req.url may already be absolute in some frameworks
    try { return new URL(target).toString(); } catch { target = '/' + target; }
  }
  const forwardedPrefix = trustProxy ? firstHeader(header(req, 'x-forwarded-prefix')) : '';
  return `${proto}://${host}${forwardedPrefix}${target}`;
}

function parseUrl(req) {
  return new URL(requestPublicUrl(req));
}

function hasPerm(claims, perm) {
  const perms = Array.isArray(claims?.perms) ? claims.perms : [];
  if (perm === 'read') return perms.includes('read') || perms.includes('write');
  return perms.includes(perm);
}

function lockFailure(currentLockId = '', reason = 'lock mismatch') {
  return {
    status: 409,
    headers: {
      'X-WOPI-Lock': currentLockId || '',
      'X-WOPI-LockFailureReason': reason,
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: Buffer.from(JSON.stringify({ error: reason })),
  };
}

function versionConflict(currentVersion, currentLockId = '') {
  return {
    status: 409,
    headers: {
      'X-WOPI-Lock': currentLockId || '',
      'X-WOPI-ItemVersion': String(currentVersion),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: Buffer.from(JSON.stringify({ error: 'version conflict' })),
  };
}

export function createWopiHandler(options) {
  const repo = options.repo;
  const storage = options.storage;
  const tokenSecret = options.tokenSecret;
  const issuer = options.issuer;
  const audience = options.audience;
  const requireProof = options.requireProof ?? true;
  const proofMaxAgeMs = options.proofMaxAgeMs ?? PROOF_MAX_AGE_DEFAULT_MS;
  const lockTtlMs = options.lockTtlMs ?? LOCK_TTL_DEFAULT_MS;
  const maxFileSize = options.maxFileSize ?? MAX_FILE_SIZE_DEFAULT;
  const postMessageOrigin = options.postMessageOrigin ?? (issuer || '');
  const trustProxy = options.trustProxy ?? true;
  const now = options.now || (() => Date.now());
  /** proofKeys: object | (() => object|Promise<object>) ; reloadProofKeys: async () => object */
  const getProofKeys = async () =>
    typeof options.proofKeys === 'function' ? options.proofKeys() : options.proofKeys || null;

  async function checkProof(req, proofUrl, accessToken) {
    if (!requireProof) return;
    const proofKeys = await getProofKeys();
    const args = {
      accessToken: accessToken || '',
      uri: proofUrl,
      timestamp: header(req, 'x-wopi-timestamp'),
      proof: header(req, 'x-wopi-proof'),
      proofOld: header(req, 'x-wopi-proofold'),
      maxAgeMs: proofMaxAgeMs,
      now: now(),
    };
    try {
      verifyProof({ ...args, proofKeys });
    } catch (err) {
      // Retry once with refreshed keys on bad signature (key rotation).
      if (err instanceof ProofError && err.reason === 'bad-signature' && options.reloadProofKeys) {
        let refreshed = null;
        try { refreshed = await options.reloadProofKeys(); } catch { /* ignore */ }
        if (refreshed) {
          verifyProof({ ...args, proofKeys: refreshed });
          return;
        }
      }
      if (err instanceof ProofError) {
        throw new HttpError(401, `proof verification failed: ${err.message}`);
      }
      throw err;
    }
  }

  async function authenticate(req, fileId) {
    const url = parseUrl(req);
    const proofUrl = requestPublicUrl(req, { trustProxy });
    const accessToken = url.searchParams.get('access_token') || '';

    // 1. Verify proof FIRST, before anything else, in production.
    await checkProof(req, proofUrl, accessToken);

    // 2. Verify token.
    let claims;
    try {
      claims = verifyJwt(accessToken, tokenSecret, { issuer, audience, now: now() });
    } catch (err) {
      if (err instanceof TokenError) throw new HttpError(401, `invalid token: ${err.message}`);
      throw err;
    }

    if (claims.file !== fileId) throw new HttpError(401, 'token not valid for this file');
    return { claims, url, accessToken };
  }

  async function checkDbAccess(file, claims, requiredPerm = 'read') {
    if (repo.canUserAccess) {
      const ok = await repo.canUserAccess({
        fileId: file.fileId, claims, file, requiredPerm,
      });
      if (!ok) throw new HttpError(403, 'no access');
    } else if (file.tenantId !== claims.tenant) {
      throw new HttpError(403, 'no access');
    }
  }

  async function authorize(file, claims, requiredPerm) {
    if (!hasPerm(claims, requiredPerm)) throw new HttpError(403, `missing permission: ${requiredPerm}`);
    await checkDbAccess(file, claims, requiredPerm);
  }

  async function loadFileForClaims(fileId, claims) {
    const file = await repo.getFile(fileId);
    if (!file) throw new HttpError(404, 'file not found');
    await checkDbAccess(file, claims, 'read');
    return file;
  }

  async function canDo(file, claims, requiredPerm) {
    if (!file.deletedAt && hasPerm(claims, requiredPerm)) {
      try { await checkDbAccess(file, claims, requiredPerm); return true; }
      catch { /* denied */ }
    }
    return false;
  }

  // ---- CheckFileInfo -----------------------------------------------------
  async function checkFileInfo(fileId, claims, file) {
    const [canWrite, canRename, canDelete, canWriteRelative] = await Promise.all([
      canDo(file, claims, 'write'),
      canDo(file, claims, 'rename'),
      canDo(file, claims, 'delete'),
      canDo(file, claims, 'write_relative'),
    ]);
    const info = {
      BaseFileName: file.name,
      Size: file.size,
      Version: String(file.version),
      OwnerId: file.ownerId,
      UserId: claims.sub,
      UserFriendlyName: claims.name || claims.sub,
      UserCanWrite: canWrite,
      UserCanRename: canRename,
      UserCanNotWriteRelative: !canWriteRelative,
      SupportsUpdate: true,
      SupportsLocks: true,
      SupportsRename: true,
      SupportsDeleteFile: canDelete,
      SupportsUserInfo: true,
      PostMessageOrigin: postMessageOrigin,
      LastModifiedTime: file.updatedAt,
      access_token_ttl: typeof claims.exp === 'number' ? claims.exp * 1000 : now() + 15 * 60_000,
      DisableCopy: Boolean(claims.no_copy),
      DisablePrint: Boolean(claims.no_print),
      HidePrintOption: Boolean(claims.no_print),
      DisableExport: Boolean(claims.no_export),
      HideExportOption: Boolean(claims.no_export),
      IsAnonymousUser: claims.anonymous === true,
    };
    return jsonResponse(200, info);
  }

  // ---- GetFile -----------------------------------------------------------
  async function getFile(fileId, claims, file, req) {
    let bytes;
    try {
      bytes = await readCurrentVersion(file);
    } catch {
      throw new HttpError(404, 'content not found');
    }
    const headers = {
      'Content-Type': file.mime || 'application/octet-stream',
      'Content-Length': String(bytes.length),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      'X-WOPI-ItemVersion': String(file.version),
      'Cache-Control': 'no-store',
    };
    // Optional Range: bytes=start-end
    const range = header(req, 'range');
    const match = range.match(/^bytes=(\d*)-(\d*)$/);
    if (match && (match[1] || match[2]) && bytes.length > 0) {
      let start; let end;
      if (match[1] === '') {                 // bytes=-N : last N bytes
        start = Math.max(0, bytes.length - Number(match[2]));
        end = bytes.length - 1;
      } else {
        start = Number(match[1]);
        end = match[2] === '' ? bytes.length - 1 : Math.min(Number(match[2]), bytes.length - 1);
      }
      if (start > end || start >= bytes.length) {
        return { status: 416, headers: { 'Content-Range': `bytes */${bytes.length}` }, body: Buffer.alloc(0) };
      }
      const slice = bytes.subarray(start, end + 1);
      return {
        status: 206,
        headers: {
          ...headers,
          'Content-Length': String(slice.length),
          'Content-Range': `bytes ${start}-${end}/${bytes.length}`,
          'Accept-Ranges': 'bytes',
        },
        body: slice,
      };
    }
    return { status: 200, headers, body: bytes };
  }

  async function readCurrentVersion(file) {
    if (file.version === 0) return Buffer.alloc(0);
    if (storage.readVersion) return storage.readVersion(file.tenantId, file.fileId, file.version);
    const key = `tenants/${file.tenantId}/files/${file.fileId}/${file.version}`;
    return storage.read(key);
  }

  // ---- PutFile -----------------------------------------------------------
  async function putFile(fileId, claims, file, req, body) {
    await authorize(file, claims, 'write');

    const override = header(req, 'x-wopi-override').toUpperCase();
    if (override !== 'PUT') throw new HttpError(400, 'X-WOPI-Override: PUT required');

    if (body.length > maxFileSize) throw new HttpError(413, 'file too large');

    const currentLock = await repo.getLock(fileId);
    const currentLockId = currentLock?.lockId || '';
    const providedLockValue = header(req, 'x-wopi-lock') || '';

    if (currentLockId) {
      if (providedLockValue !== currentLockId) return lockFailure(currentLockId, 'lock mismatch');
    } else {
      // Unlocked: valid if current size is 0 (document creation); otherwise 409.
      if (file.size > 0) return lockFailure('', 'file not locked and not empty');
    }

    // Optimistic concurrency. Our contract uses X-WOPI-ItemVersion; coolwsd
    // sends its known last-modified as `X-COOL-WOPI-Timestamp`. We verify
    // X-WOPI-ItemVersion always, and last-modified when explicitly enabled.
    const itemVersion = header(req, 'x-wopi-itemversion') || header(req, 'x-wopi-item-version');
    if (itemVersion !== '' && itemVersion !== String(file.version)) {
      return versionConflict(file.version, currentLockId);
    }
    if (options.enforceLastModifiedTimestamp) {
      const lm = header(req, 'x-cool-wopi-timestamp');   // last-modified, not proof
      if (lm !== '' && file.updatedAt !== lm) return versionConflict(file.version, currentLockId);
    }

    const nextVersion = file.version + 1;
    const storageKey = `tenants/${file.tenantId}/files/${fileId}/${nextVersion}`;
    // Write to a new object; never overwrite an old version.
    if (storage.writeVersion) {
      await storage.writeVersion(file.tenantId, fileId, nextVersion, body);
    } else {
      await storage.write(storageKey, body);
    }

    const result = await repo.commitNewVersion({
      fileId,
      size: body.length,
      updatedBy: claims.sub,
      expectedVersion: file.version,   // reject if someone saved concurrently
    });
    if (!result || result.conflict) {
      // Leave any just-written object unreferenced; reconciliation can clean it
      // up. Never delete `storageKey` here: a concurrent winner may reference
      // the same version key.
      return versionConflict(result?.version ?? file.version, currentLockId);
    }

    await repo.audit?.({
      type: 'file.put', fileId, tenantId: file.tenantId, userId: claims.sub,
      version: result.file.version, size: body.length,
    });

    return {
      status: 200,
      headers: {
        'X-WOPI-ItemVersion': String(result.file.version),
        'Content-Type': 'application/json; charset=utf-8',
      },
      // Body is optional in WOPI; we return what coolwsd looks for.
      body: Buffer.from(JSON.stringify({
        Version: String(result.file.version),
        LastModifiedTime: result.file.updatedAt,
      })),
    };
  }

  // ---- Locks -------------------------------------------------------------
  async function lockOp(fileId, claims, req, override) {
    const lockId = header(req, 'x-wopi-lock');
    const oldLockId = header(req, 'x-wopi-oldlock') || null;
    const currentLock = await repo.getLock(fileId);
    const currentLockId = currentLock?.lockId || '';

    switch (override) {
      case 'LOCK': {
        if (!lockId) throw new HttpError(400, 'X-WOPI-Lock required');
        const res = await repo.acquireLock(fileId, lockId, lockTtlMs, oldLockId);
        if (!res.ok) return lockFailure(res.currentLockId || '', 'locked by other');
        await repo.audit?.({ type: 'file.lock', fileId, userId: claims.sub });
        return { status: 200, headers: { 'X-WOPI-Lock': '' }, body: Buffer.alloc(0) };
      }
      case 'UNLOCK': {
        if (!lockId) throw new HttpError(400, 'X-WOPI-Lock required');
        const res = await repo.releaseLock(fileId, lockId, oldLockId);
        if (!res.ok) return lockFailure(res.currentLockId || '', 'lock mismatch');
        await repo.audit?.({ type: 'file.unlock', fileId, userId: claims.sub });
        return { status: 200, headers: { 'X-WOPI-Lock': '' }, body: Buffer.alloc(0) };
      }
      case 'REFRESH_LOCK': {
        if (!lockId) throw new HttpError(400, 'X-WOPI-Lock required');
        const res = await repo.refreshLock(fileId, lockId, lockTtlMs);
        if (!res.ok) return lockFailure(res.currentLockId || '', 'lock mismatch');
        return { status: 200, headers: { 'X-WOPI-Lock': '' }, body: Buffer.alloc(0) };
      }
      case 'GET_LOCK':
        return { status: 200, headers: { 'X-WOPI-Lock': currentLockId }, body: Buffer.alloc(0) };
      default:
        throw new HttpError(400, `unsupported lock operation ${override}`);
    }
  }

  // ---- Rename ------------------------------------------------------------
  async function renameFile(fileId, claims, req, file) {
    await authorize(file, claims, 'rename');
    const currentLock = await repo.getLock(fileId);
    if (currentLock?.lockId) {
      const provided = header(req, 'x-wopi-lock');
      if (provided !== currentLock.lockId) return lockFailure(currentLock.lockId, 'lock mismatch');
    }
    let requestedNoExt = header(req, 'x-wopi-requestedname');
    if (!requestedNoExt) throw new HttpError(400, 'X-WOPI-RequestedName required');
    requestedNoExt = sanitizeFileName(requestedNoExt);

    // WOPI `X-WOPI-RequestedName` excludes the file extension. Keep the
    // current extension; tolerate a client that sends it anyway.
    const dot = file.name.lastIndexOf('.');
    const ext = dot > 0 ? file.name.slice(dot) : '';
    if (ext && requestedNoExt.toLowerCase().endsWith(ext.toLowerCase())) {
      requestedNoExt = requestedNoExt.slice(0, -ext.length);
    }
    const clean = sanitizeFileName(requestedNoExt + ext);
    if (!requestedNoExt || !clean || clean.includes('/') || clean.includes('\\') ||
        clean === '.' || clean === '..') {
      return {
        status: 400,
        headers: { 'X-WOPI-InvalidFileNameError': 'invalid name' },
        body: Buffer.alloc(0),
      };
    }
    const updated = await repo.rename({ fileId, tenantId: file.tenantId, requestedName: clean });
    if (!updated) throw new HttpError(404, 'file not found');
    await repo.audit?.({ type: 'file.rename', fileId, userId: claims.sub, name: clean });

    // Response `Name` is the new name WITHOUT path or file extension.
    let nameNoExt = updated.name;
    if (ext && nameNoExt.toLowerCase().endsWith(ext.toLowerCase())) {
      nameNoExt = nameNoExt.slice(0, -ext.length);
    }
    return {
      status: 200,
      headers: { 'X-WOPI-ValidRelativeTarget': updated.name },
      body: Buffer.from(JSON.stringify({ Name: nameNoExt })),
    };
  }

  // ---- Delete ------------------------------------------------------------
  async function deleteFile(fileId, claims, file) {
    await authorize(file, claims, 'delete');
    const currentLock = await repo.getLock(fileId);
    if (currentLock?.lockId) return lockFailure(currentLock.lockId, 'locked');
    const ok = await repo.softDelete({ fileId, tenantId: file.tenantId });
    if (!ok) throw new HttpError(404, 'file not found');
    await repo.audit?.({ type: 'file.delete', fileId, userId: claims.sub });
    return { status: 200, headers: {}, body: Buffer.alloc(0) };
  }

  // ---- PutRelative -------------------------------------------------------
  async function putRelative(fileId, claims, req, body, file) {
    await authorize(file, claims, 'write_relative');
    if (body.length > maxFileSize) throw new HttpError(413, 'file too large');

    const relativeTarget = header(req, 'x-wopi-relativetarget');
    const suggestedTarget = header(req, 'x-wopi-suggestedtarget');
    if (relativeTarget && suggestedTarget) throw new HttpError(400, 'both RelativeTarget and SuggestedTarget');

    const ext = file.name.includes('.') ? file.name.slice(file.name.lastIndexOf('.')) : '';
    let targetName;
    if (relativeTarget) {
      targetName = relativeTarget;
    } else if (suggestedTarget) {
      if (suggestedTarget.startsWith('.')) {
        const base = file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name;
        targetName = base + suggestedTarget;
      } else {
        targetName = suggestedTarget;
      }
    } else {
      const base = file.name.includes('.') ? file.name.slice(0, file.name.lastIndexOf('.')) : file.name;
      targetName = `${base}-copy${ext}`;
    }
    const clean = sanitizeFileName(targetName, { defaultExtension: ext });
    // Conflict if same-name file exists in tenant.
    if (repo.listFiles) {
      const existing = await repo.listFiles(claims.tenant);
      if (existing.some((f) => f.name === clean && f.fileId !== fileId)) {
        return {
          status: 409,
          headers: { 'X-WOPI-ValidRelativeTarget': clean + '-1' + ext },
          body: Buffer.alloc(0),
        };
      }
    }

    const created = await repo.createFile({
      tenantId: claims.tenant, ownerId: claims.sub, name: clean, mime: file.mime,
    });
    // Copy current bytes as version 1 of the new file.
    let current = Buffer.alloc(0);
    try { current = await readCurrentVersion(file); } catch { current = Buffer.alloc(0); }
    const bytes = body.length > 0 ? body : current;   // PutRelative sends new contents
    if (bytes.length > 0) {
      if (storage.writeVersion) await storage.writeVersion(claims.tenant, created.fileId, 1, bytes);
      else await storage.write(`tenants/${claims.tenant}/files/${created.fileId}/1`, bytes);
      await repo.commitNewVersion({ fileId: created.fileId, size: bytes.length, updatedBy: claims.sub });
    }

    await repo.audit?.({ type: 'file.put_relative', fileId, newFileId: created.fileId, name: clean });

    return {
      status: 200,
      headers: { 'X-WOPI-ValidRelativeTarget': clean, 'X-WOPI-ItemVersion': bytes.length > 0 ? '1' : '0' },
      body: Buffer.from(JSON.stringify({ Name: clean })),
    };
  }

  // ---- dispatch ----------------------------------------------------------
  async function handle(req, body) {
    const method = (req.method || 'GET').toUpperCase();
    const url = parseUrl(req);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (path === '/healthz' && method === 'GET') {
      return jsonResponse(200, { status: 'ok', version: process.env.GIT_SHA || 'dev' });
    }

    // POST verb for WOPI operations; GET/POST contents.
    const contentsMatch = path.match(/^\/wopi\/files\/([^/]+)\/contents$/);
    const fileMatch = path.match(/^\/wopi\/files\/([^/]+)$/);

    if (!contentsMatch && !fileMatch) return errorResponse(404, 'not found');

    const fileId = decodeURIComponent((contentsMatch || fileMatch)[1]);
    const rawBody = body ?? req.body ?? Buffer.alloc(0);
    const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody ?? '');

    let auth;
    try {
      auth = await authenticate(req, fileId);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err.status, err.message, err.headers);
      throw err;
    }

    let file;
    try {
      file = await loadFileForClaims(fileId, auth.claims);
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err.status, err.message, err.headers);
      throw err;
    }

    const { claims } = auth;

    try {
      if (contentsMatch) {
        if (method === 'GET') return await getFile(fileId, claims, file, req);
        if (method === 'POST') return await putFile(fileId, claims, file, req, bodyBuf);
        return errorResponse(405, 'method not allowed');
      }

      if (fileMatch) {
        if (method === 'GET') return await checkFileInfo(fileId, claims, file);
        if (method === 'POST') {
          const override = header(req, 'x-wopi-override').toUpperCase();
          switch (override) {
            case 'LOCK':
              await authorize(file, claims, 'write');
              return await lockOp(fileId, claims, req, override);
            case 'UNLOCK':
            case 'REFRESH_LOCK':
              await authorize(file, claims, 'write');
              return await lockOp(fileId, claims, req, override);
            case 'GET_LOCK':
              return await lockOp(fileId, claims, req, override);
            case 'RENAME_FILE':
              return await renameFile(fileId, claims, req, file);
            case 'DELETE_FILE':
              return await deleteFile(fileId, claims, file);
            case 'PUT_RELATIVE':
              return await putRelative(fileId, claims, req, bodyBuf, file);
            case 'PUT':
              // Some clients put contents against the root; reject clearly.
              return errorResponse(400, 'PUT contents go to /contents');
            default:
              return errorResponse(400, `unsupported X-WOPI-Override: ${override || '(none)'}`);
          }
        }
        return errorResponse(405, 'method not allowed');
      }
    } catch (err) {
      if (err instanceof HttpError) return errorResponse(err.status, err.message, err.headers);
      throw err;
    }

    return errorResponse(404, 'not found');
  }

  return { handle, requestPublicUrl: (req) => requestPublicUrl(req, { trustProxy }) };
}

export { emptyResponse };
