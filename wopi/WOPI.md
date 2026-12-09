# WOPI host contract

This is the exact contract our SaaS app must implement so that `coolwsd` can open,
edit and save documents. It is the core of the product — the editor is a rendering
and collaboration engine, not a file manager.

Reference: Microsoft WOPI (MS-WOPI), plus Collabora's implementation in
`wsd/wopi/WopiStorage.cpp` and `wsd/ProofKey.cpp`.

> **Deployment domain:** in this project `<domain>` = `iteron.deeven.me`, so the
> editor is `https://edit.iteron.deeven.me` and the WOPI host is
> `https://app.iteron.deeven.me`. See `infra/cloudflare/README.md` for DNS.

---

## 1. Roles

```
Browser ──► our app (WOPI host)      owns users, files, permissions, billing
   │            ▲
   │ iframe     │ WOPI REST (server-to-server)
   ▼            │
editor.<domain> (coolwsd) ──► forks a kit process per open document
```

- The browser loads our app. Our app mints a short-lived **access token** and an
  iframe URL.
- The iframe loads `coolwsd`, which calls **our** WOPI endpoints for file metadata,
  bytes, locks and saves.
- The browser never talks to storage directly.

## 2. Discovery

At startup (and periodically) fetch:

```
GET https://edit.<domain>/hosting/discovery
```

Parse:

- `<app name="writer|calc|impress">` → `<action name="edit|view" urlsrc="...">`.
  The `urlsrc` contains `<WOPISrc>` and `<access_token>` placeholders.
- `<proof-key modulus="..." exponent="..." oldmodulus="..." oldexponent="..."/>`
  (all base64). Use it to verify every WOPI request. If the element is absent,
  the server was started without a proof key — refuse to start in production.

Cache discovery for ~5 minutes; refresh the proof key on rotation. Keep the old
key to validate `X-WOPI-ProofOld` during overlap.

## 3. Editor URL

Preferred: use the discovery `urlsrc` and substitute:

```text
WOPISrc     = https://app.<domain>/wopi/files/<fileId>   (URL-encoded)
access_token = <opaque or signed token>
```

If constructing manually:

```text
https://edit.<domain>/browser/dist/cool.html
  ?WOPISrc=https%3A%2F%2Fapp.<domain>%2Fwopi%2Ffiles%2F<fileId>
  &access_token=<token>
  &lang=en
  &permission=edit            # or view / read
```

Rules:

- `WOPISrc` is the **document identity**. It must be stable for the lifetime of
  the document and identical for every collaborator, or coolwsd will open two
  independent sessions that cannot see each other.
- Do not put tenant data or storage paths in `fileId`; use an opaque ID and look
  up the tenant from the token.
- Set `permission=view` for read-only users and enforce it again in
  `CheckFileInfo` (`UserCanWrite=false`). Never trust the iframe parameter alone.

## 4. Access tokens

Two acceptable designs:

| Design | Pros | Cons |
|---|---|---|
| **Signed JWT** (RS256/EdDSA) | Stateless, fast, easy to rotate | Cannot revoke before expiry |
| **Opaque token in Redis** | Instant revoke, per-request audit | Extra round trip |

Recommendation: **short-lived JWT (5–15 min) + refresh**, with claims:

```json
{
  "iss": "https://app.<domain>",
  "aud": "https://edit.<domain>",
  "sub": "user_123",
  "tenant": "t_abc",
  "file": "f_9f2c...",
  "perms": ["read", "write"],
  "jti": "...",
  "iat": 1765000000,
  "exp": 1765000900
}
```

Validation on **every** WOPI call:

1. Signature and `aud`/`iss`.
2. `exp` / `nbf` with a small leeway.
3. `file` matches the `fileId` in the path.
4. `tenant` still owns the file and the user still has access.
5. If the token is expired but the document is open, coolwsd uses
   `access_token_ttl` and the postMessage `App_TokenExpired` flow; implement the
   refresh endpoint so editing does not silently stop.

Token in the URL **must** be treated as a secret: no referrer leakage
(`Referrer-Policy: no-referrer`), no logs, short TTL, one file per token.

## 5. File identity and storage

- `fileId`: opaque, URL-safe, e.g. `f_<uuid>` or a ULID. Never a path.
- Metadata: Postgres (`files` table) with `tenant_id`, `owner_id`, `name`, `size`,
  `mime`, `version`, `updated_at`, `deleted_at`.
- Bytes: object storage key `tenants/<tenant>/files/<fileId>/<version>`.
- Never serve storage URLs or signed object-store links to the browser; stream
  through the WOPI host so permissions and audit are enforced.
- Keep **immutable versions**: `PutFile` writes a new object and updates metadata.
  `Version` in `CheckFileInfo` must change on every save (monotonic counter or
  content hash).

## 6. Endpoints

Base: `https://app.<domain>/wopi/files/{fileId}`

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/wopi/files/{fileId}` | **CheckFileInfo** — metadata + permissions |
| `GET` | `/wopi/files/{fileId}/contents` | **GetFile** — stream bytes |
| `POST` | `/wopi/files/{fileId}/contents` | **PutFile** — save bytes |
| `POST` | `/wopi/files/{fileId}` + `X-WOPI-Override: LOCK` | Lock |
| `POST` | `...` + `UNLOCK` | Unlock |
| `POST` | `...` + `REFRESH_LOCK` | Refresh lock |
| `POST` | `...` + `GET_LOCK` | Read current lock |
| `POST` | `...` + `RENAME_FILE` | Rename |
| `POST` | `...` + `DELETE_FILE` | Delete |
| `POST` | `...` + `PUT_RELATIVE` | Create a copy / Save As |
| `GET` | `/healthz` | Our own liveness (not WOPI) |

Every request carries:

- `access_token` query parameter (secret).
- `X-WOPI-Proof`, `X-WOPI-ProofOld`, `X-WOPI-TimeStamp` (verify — see §8).
- `X-WOPI-ItemVersion` on state-changing calls when available.

## 7. CheckFileInfo (GET)

Return JSON (HTTP 200). Minimum fields:

```json
{
  "BaseFileName": "Q4 plan.xlsx",
  "Size": 184320,
  "Version": "42",
  "OwnerId": "user_owner",
  "UserId": "user_123",
  "UserFriendlyName": "Ada Lovelace",
  "UserCanWrite": true,
  "UserCanNotWriteRelative": false,
  "SupportsUpdate": true,
  "SupportsLocks": true,
  "SupportsRename": true,
  "SupportsDeleteFile": true,
  "SupportsUserInfo": true,
  "PostMessageOrigin": "https://app.<domain>",
  "LastModifiedTime": "2026-12-09T10:00:00Z",
  "access_token_ttl": 1765000900000
}
```

Useful optional fields for plans/security:

| Field | Effect |
|---|---|
| `HidePrintOption`, `DisablePrint` | disable print |
| `HideExportOption`, `DisableExport` | disable download/export |
| `DisableCopy` | disable copy out |
| `UserCanOnlyComment` | comment-only role |
| `UserCanOnlyManageRedlines` | track-changes-only role |
| `WatermarkText` | watermark (e.g. free/trial tier) |
| `IsAnonymousUser` | guest links |
| `UserExtraInfo` | avatar/color for presence |
| `TemplateSaveAs`, `TemplateSource` | "new from template" |
| `EnableOwnerTermination` | owner can end session |
| `DownloadAsPostMessage` | route downloads through the app |

Errors: `401` invalid/expired token, `404` unknown file, `403` no access.

## 8. GetFile / PutFile

**GetFile**: stream the current version with correct `Content-Type` and
`Content-Length`. Support `Range` if large files matter. `404` if deleted.

**PutFile**: body is the full new document.

1. Validate token, proof, and `X-WOPI-ItemVersion` (if present) against the current
   version. On mismatch return `409` with `X-WOPI-ItemVersion` so coolwsd can retry
   or reload — do **not** silently overwrite.
2. Enforce `UserCanWrite` and plan limits (size, storage).
3. Write to a new object key; fsync/complete the upload.
4. Update Postgres atomically (version++, size, mtime, updated_by).
5. Return `200` with `X-WOPI-ItemVersion: <new version>`.
6. Emit an audit event and invalidate caches.

PutFile may be called often (autosave); make it idempotent per version and avoid
holding a DB transaction during the object upload.

## 9. Locks

Implement WOPI locks with Redis (`SET key value NX PX ttl`):

- `LOCK`: acquire; `200` with `X-WOPI-Lock: <lockId>` or `409` with the current
  lock and `X-WOPI-LockFailureReason`.
- `UNLOCK`: delete only if `X-WOPI-Lock` matches; otherwise `409`.
- `REFRESH_LOCK`: extend TTL if it matches.
- `GET_LOCK`: return current lock (or empty).
- TTL longer than the longest expected save, short enough to recover from a crash
  (e.g. 30 min, refreshed by coolwsd).

If `SupportsLocks=false`, coolwsd will not lock, and concurrent saves can clobber.
We should support locks.

`X-WOPI-OldLock` is used for lock hand-off; honour it on `LOCK`/`UNLOCK` where
present.

## 10. Rename / Delete / PutRelative

- `RENAME_FILE`: `X-WOPI-RequestedName`; sanitize (no path separators, length
  limit, extension policy); update metadata; `200` or `400` with
  `X-WOPI-InvalidFileNameError`.
- `DELETE_FILE`: soft-delete + async hard delete; `200`.
- `PUT_RELATIVE`: `X-WOPI-SuggestedTarget` (extension may be relative) or
  `X-WOPI-RelativeTarget`; create a new file; return `200` with
  `X-WOPI-ValidRelativeTarget`. Enforce "Save As" permission
  (`UserCanNotWriteRelative`).

## 11. Proof-key verification (exact)

coolwsd signs `access_token + URI + timestamp` with RSA-SHA256. The payload is
**not** a plain concatenation — it is a length-prefixed binary blob:

```
int32_be(len(access_token)) || access_token
int32_be(len(uri_upper))    || uri_upper
int32_be(8)                 || int64_be(dotnet_ticks)
```

- `uri_upper` is the **full request URI, ASCII-uppercased** (scheme, host, path,
  query). The query includes `access_token` exactly as sent (not re-encoded).
- `dotnet_ticks` is `X-WOPI-TimeStamp`: 100 ns intervals since `0001-01-01Z`
  (`unix_ns / 100 + 621355968000000000`).
- Signature = RSA-SHA256 over the blob, PKCS#1 v1.5, base64.
- `X-WOPI-Proof` is verified with the discovery `modulus`/`exponent`;
  `X-WOPI-ProofOld` with `oldmodulus`/`oldexponent`.
- Reject if the timestamp is more than ~5 minutes from server time (keep clocks
  NTP-synced). Reject if the URI used for verification differs from the one the
  client signed — beware proxies that rewrite scheme/host.

Reference implementation (Python, `cryptography`):

```python
import base64, struct, time
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa

def dotnet_ticks(now=None):
    now = now or time.time()
    return int(now * 10_000_000) + 621355968000000000

def _ascii_upper(value: str) -> bytes:
    raw = value.encode('utf-8')
    return bytes((c - 32) if 97 <= c <= 122 else c for c in raw)   # 'a'=97, 'z'=122

def proof_payload(access_token: str, uri: str, ticks: int) -> bytes:
    token = access_token.encode('utf-8')
    upper = _ascii_upper(uri)
    return (struct.pack('>i', len(token)) + token +
            struct.pack('>i', len(upper)) + upper +
            struct.pack('>i', 8) + struct.pack('>q', ticks))

def verify(public_key: rsa.RSAPublicKey, access_token: str, uri: str,
           ticks: int, signature_b64: str) -> None:
    public_key.verify(
        base64.b64decode(signature_b64),
        proof_payload(access_token, uri, ticks),
        padding.PKCS1v15(),
        hashes.SHA256(),
    )
```

Build the public key from discovery:

```python
import base64
from cryptography.hazmat.primitives.asymmetric import rsa

def public_key(modulus_b64: str, exponent_b64: str) -> rsa.RSAPublicKey:
    n = int.from_bytes(base64.b64decode(modulus_b64), 'big')
    e = int.from_bytes(base64.b64decode(exponent_b64), 'big')
    return rsa.RSAPublicNumbers(e, n).public_key()
```

Cache the key; on failure, refresh discovery once and retry before returning 401.

## 12. Multi-tenancy

- Resolve `tenant` from the **token**, never from a path or header the client can
  forge.
- Storage keys and DB rows carry `tenant_id`; every query filters on it.
- Per-tenant policy: max file size, allowed extensions, watermark, AI on/off,
  retention, SSO config.
- For siloed enterprise tenants, run a dedicated coolwsd pool and point their
  `editor.<tenant>` subdomain at it; the WOPI host is shared but tokens are
  audience-scoped to that pool.
- `alias_groups` in `coolwsd.xml` must list **our** WOPI host(s) only; `mode=groups`.

## 13. Security rules

- Verify proof **before** parsing the body; reject missing proof in production.
- Constant-time token checks; no tokens in access logs or analytics.
- `PostMessageOrigin` locked to our origin; validate `message` events' `origin`.
- Enforce file type + size on upload; scan for malware before first open.
- Never follow user-supplied URLs from document content; configure
  `net.lok_allow` to deny by default.
- Per-tenant rate limits on CheckFileInfo/PutFile; PutFile can be hot.
- Audit: `open`, `save`, `download`, `rename`, `delete`, `share`, `permission_change`.
- Run `coolwsd` with its seccomp profile, non-root, read-only root FS; macros off.

## 14. Error handling

| Code | Meaning | coolwsd behaviour |
|---|---|---|
| `401` | bad/expired token | shows auth error; refresh flow |
| `403` | no permission | read-only / denied |
| `404` | file gone | unload |
| `409` | lock/version conflict | retries or reloads |
| `413` | too large | rejects save |
| `500` | our bug | retries; alert |

Return JSON `{"error": "...", "code": "..."}` for our own logs; WOPI only needs
the status and the documented `X-WOPI-*` headers.

## 15. Test plan

1. `GET /hosting/discovery` → parse `urlsrc` + proof key.
2. Open a `.docx` through the iframe, edit, wait for autosave, reload → change
   persisted, version incremented.
3. Two browsers on the same `WOPISrc` → see each other's cursor; one refresh →
   still one session.
4. Two different `WOPISrc` for the same file → two sessions (expected; document
   identity bug if accidental).
5. Kill the token mid-session → refresh flow works, no data loss.
6. Concurrent save + rename → version/lock conflict handled, no clobber.
7. Tamper with `X-WOPI-Proof` → `401`.
8. Replay an old timestamp → `401`.
9. Read-only user → `UserCanWrite=false`, save rejected.
10. Tenant A token on tenant B file → `404`/`403`, never leaks metadata.
