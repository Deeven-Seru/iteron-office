# WOPI host (`@iteron/wopi-host`)

A framework-free, zero-dependency **WOPI host core** for Iteron Office. It implements
what `coolwsd` needs to open, edit, save and rename documents — and it **verifies
coolwsd's proof key byte-exactly**. Works on Node 20+.

This is a **first vertical slice**, not a production SaaS. What is done vs what
remains is at the bottom.

## Run

```bash
cd wopi-host
node --test                       # 24 tests, incl. Microsoft's known-good proof vector
```

```bash
WOPI_TOKEN_SECRET=$(openssl rand -hex 32) \
APP_URL=https://app.iteron.deeven.me \
EDITOR_URL=https://edit.iteron.deeven.me \
WOPI_REQUIRE_PROOF=true \
node src/server.mjs
```

Point `EDITOR_URL` at a real coolwsd, or `WOPI_PROOF_KEYS_JSON` with
`{"modulus","exponent","oldmodulus","oldexponent"}` (base64, from
`/hosting/discovery`). With `WOPI_REQUIRE_PROOF=false`, proof checking is off —
**local testing only**.

### Local demo without coolwsd

```bash
WOPI_REQUIRE_PROOF=false DEV_SEED=1 WOPI_TOKEN_SECRET=dev \
APP_URL=http://localhost:3000 EDITOR_URL=http://localhost:9980 \
node src/server.mjs
curl 'http://localhost:3000/__dev/token'
```

The `__dev/token` route is only mounted when `DEV_SEED=1`. It returns a signed
`editorUrl` for a seeded file. **Never enable in production.**

## API

### Endpoints

| Method | Path | WOPI op |
|---|---|---|
| GET | `/wopi/files/:fileId` | CheckFileInfo |
| GET | `/wopi/files/:fileId/contents` | GetFile (+ `Range`) |
| POST | `/wopi/files/:fileId/contents` `X-WOPI-Override: PUT` | PutFile |
| POST | `/wopi/files/:fileId` `X-WOPI-Override: LOCK` | Lock |
| POST | `...` `UNLOCK` | Unlock |
| POST | `...` `REFRESH_LOCK` | RefreshLock |
| POST | `...` `GET_LOCK` | GetLock |
| POST | `...` `RENAME_FILE` | RenameFile |
| POST | `...` `DELETE_FILE` | DeleteFile |
| POST | `...` `PUT_RELATIVE` | PutRelativeFile (basic) |
| GET | `/healthz` | liveness (no proof/token) |

### Required per request

- `access_token` query parameter (short-lived, **file-scoped**; secret).
- `X-WOPI-Proof`, `X-WOPI-ProofOld`, `X-WOPI-TimeStamp` (unless proof disabled).
- `X-WOPI-Override`, `X-WOPI-Lock`, `X-WOPI-RequestedName`, etc. per operation.
- `X-WOPI-Override: PUT` on PutFile; `X-WOPI-Lock` if locked; `X-WOPI-ItemVersion`
  for optimistic concurrency (extension we implement; harmless extra).

### CheckFileInfo (subset returned)

`BaseFileName`, `Size`, `Version`, `OwnerId`, `UserId`, `UserFriendlyName`,
`UserCanWrite`, `UserCanRename`, `UserCanNotWriteRelative`, `SupportsUpdate`,
`SupportsLocks`, `SupportsRename`, `SupportsDeleteFile`, `SupportsUserInfo`,
`PostMessageOrigin`, `LastModifiedTime`, `access_token_ttl`, `DisableCopy`,
`DisablePrint`, `DisableExport`, `HidePrintOption`, `HideExportOption`.

### PutFile rules implemented (Microsoft WOPI + Collabora shape)

1. Proof verified **before** body.
2. `X-WOPI-Override: PUT`.
3. If locked: `X-WOPI-Lock` must match → else `409` + current `X-WOPI-Lock`.
4. If unlocked: succeeds only if current size is `0` (document creation) → else
   `409`. `X-WOPI-Lock` is `''` when unlocked on `409`.
5. `X-WOPI-ItemVersion`, if present, must match current `Version`.
6. Size limit (`MAX_FILE_SIZE_MB`, default 100).
7. Write a **new immutable version** object; then atomically `version++` with an
   `expectedVersion` check; return `X-WOPI-ItemVersion`. Old versions are not
   mutated.
8. `X-WOPI-LockFailureReason` + `X-WOPI-Lock` on `409`.

### Locks

In-memory now; map `MemoryRepository.acquireLock/releaseLock/refreshLock/getLock`
to atomic DB operations in production:

```sql
INSERT ... ON CONFLICT ... WHERE locks.expires_at < now()
UPDATE locks SET expires_at = now() + interval WHERE lock_id = $1
```

TTL default 30 min. `X-WOPI-OldLock` supported for lock hand-off.

### Rename

- `X-WOPI-RequestedName` = name **without extension**; extension is preserved.
- Current extension kept; a sent extension is tolerated; no double extension.
- `sanitizeFileName()` strips directories + control chars; path separators can
  never escape a directory. Invalid → `400` + `X-WOPI-InvalidFileNameError`.
- `X-WOPI-Lock` must match if locked. **FileId / WOPISrc never change.**
- Response `Name` = new name **without path or extension**.
- Conflict-with-existing-name is partially scaffolded in `PUT_RELATIVE`;
  `RenameFile` needs a repo `rename` conflict check before production.

### Tokens

`issueFileToken(...)`. Claims: `iss`, `aud`, `sub`, `tenant`, `file`, `perms`
(`read`, `write`, `rename`, `delete`, `write_relative`, optional `no_copy`,
`no_print`, `no_export`, `anonymous`), `jti`, `iat`, `exp`, `name`. `exp`/`nbf`,
`iss`, `aud`, signature checked; `file` must match `fileId`; `tenant` must still
match `file.tenantId`; `repo.canUserAccess` hook for real sharing checks.
**Secret** = `WOPI_TOKEN_SECRET`; use a KMS/secret manager (Azure Key Vault on
Azure). Short TTL; no token logging; `Referrer-Policy: no-referrer`.

### Proof key verification

Exact reimplementation of `wsd/ProofKey.cpp`. Signed payload:

```
int32_be(len(access_token)) || access_token
int32_be(len(uri_upper))    || uri_upper
int32_be(8)                 || int64_be(dotnet_ticks)
```

- `uri_upper` = full request URI incl. query, **ASCII-uppercased**.
- `access_token` raw, not URI-decoded.
- `X-WOPI-TimeStamp` = .NET ticks (`unix_ms * 10000 + 621355968000000000`).
- RSA-SHA256, PKCS#1 v1.5, base64. Current **and** old key; `X-WOPI-Proof` /
  `X-WOPI-ProofOld`; reject timestamps older than `proofMaxAgeMs` (5 min
  default); retry once after re-fetching discovery on bad signature (rotation).
- **Proxy correctness:** reconstruct `scheme://host/path?query`. Honour
  `X-Forwarded-Proto`, `X-Forwarded-Host`, `X-Forwarded-Prefix`. Do not re-encode
  or re-order query params. Confirm public `Host`/scheme match what coolwsd sees.
- Public key from discovery `<proof-key modulus=... exponent=...>` (base64,
  big-endian); `value` is a CAPI blob and is not used.

**Passes upstream test vectors:** Microsoft's known-good sample + payload layout +
own RSA round trip.

## Clerk authentication (optional)

See [`CLERK-AUTH.md`](CLERK-AUTH.md). `src/clerk-auth.mjs` verifies **Clerk**
sessions (optional `@clerk/backend`), maps `sub` + Clerk `org_id`/`sub` to WOPI
`sub` + `tenant`, optionally fetches profile, and issues the same short-lived
file-scoped token used above. `server.mjs` can expose `POST /auth/wopi-token`
when `AUTH_PROVIDER=clerk`. No Clerk/Twenty source is copied.

## Connecting coolwsd

```bash
python3 scripts/configure-coolwsd.py \
  --input  coolwsd.orig.xml --output coolwsd.prod.xml \
  --server-name https://edit.iteron.deeven.me \
  --wopi-host   https://app.iteron.deeven.me \
  --brand       "Iteron Office" \
  --brand-url   https://iteron.deeven.me --ssl false
```

`alias_groups mode=groups` trusts **only** `https://app.iteron.deeven.me`.
Editor URL:

```
https://edit.iteron.deeven.me/browser/dist/cool.html
  ?WOPISrc=<urlencoded https://app.iteron.deeven.me/wopi/files/f_...>
  &access_token=<token>&lang=en&permission=edit
```

`CheckFileInfo.PostMessageOrigin` must equal the app origin; the app must verify
postMessage `origin`; `SupportsLocks` stays `true`.

## Production adapters to add

### Persistence

**Implemented adapters in addition to the in-memory test repo:**

- `MongoRepository` (`mongo.mjs`) — actual MongoDB Atlas tested. Atomic
  `findOneAndUpdate` version checks; unique file id; locks + expiry; audit;
  rename/soft-delete. **Unique-name conflicts + hard-delete reconciliation are
  not complete.**
- `GridFsStorage` (`gridfs.mjs`) — immutable version blobs in MongoDB GridFS;
  tested. Works without a separate object store. Full WOPI round trip tested.
- `LocalFileStorage` (`local-storage.mjs`) — safe single-replica filesystem
  storage; tested. Not for multi-replica.
- `S3Storage` (`s3.mjs`) — S3-compatible `PutObject`, `GetObject`, list +
  delete, immutable keys, `keyPrefix`, temp/session credentials; injected-client
  tests. **AWS / Cloudflare R2 / MinIO / Tencent COS S3-compatible**; not yet
  tested against a live bucket. `tencentCosStorage()` maps Tencent `SecretId` /
  `SecretKey`, `COS_REGION`, `COS_BUCKET` (incl. `-appid`) + COS S3 endpoint.

**PostgreSQL remains a production recommendation** if your SQL/team already has
it. Choose `MONGODB_URI` + `MONGODB_DB`, `STORAGE_DRIVER=gridfs` for MongoDB.

Server auto-selects:
```text
MONGODB_URI set                 -> MongoRepository
STORAGE_DRIVER=gridfs (default) -> GridFsStorage
STORAGE_DRIVER=local            -> LocalFileStorage
STORAGE_DRIVER=memory           -> MemoryStorage
STORAGE_DRIVER=s3               -> S3Storage
STORAGE_DRIVER=cos              -> Tencent COS S3-compatible
```

S3-compatible env:
```text
S3_ENDPOINT S3_REGION S3_BUCKET S3_ACCESS_KEY_ID S3_SECRET_ACCESS_KEY
S3_SESSION_TOKEN S3_KEY_PREFIX S3_FORCE_PATH_STYLE
# Tencent COS aliases:
COS_REGION COS_BUCKET COS_SECRET_ID COS_SECRET_KEY COS_SESSION_TOKEN COS_KEY_PREFIX
COS_ENDPOINT TENCENT_SECRET_ID TENCENT_SECRET_KEY
```
For `STORAGE_DRIVER=cos`, endpoint defaults to
`https://cos.<COS_REGION>.myqcloud.com`; bucket includes your APP ID; region e.g.
`ap-singapore`. Without `MONGODB_URI`, in-memory repo remains unless storage
driver separately selects object storage.

### PostgreSQL repository (recommended)

```sql
CREATE TABLE files (
  file_id        text PRIMARY KEY,              -- opaque f_<uuid>; WOPISrc-stable
  tenant_id      text NOT NULL,
  owner_id       text NOT NULL,
  name           text NOT NULL,
  mime           text NOT NULL DEFAULT 'application/octet-stream',
  size           bigint NOT NULL DEFAULT 0,
  version        bigint NOT NULL DEFAULT 0,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  updated_by     text,
  deleted_at     timestamptz
);
CREATE INDEX files_tenant_idx ON files (tenant_id) WHERE deleted_at IS NULL;

CREATE TABLE locks (
  file_id    text PRIMARY KEY REFERENCES files(file_id),
  lock_id    text NOT NULL,
  expires_at timestamptz NOT NULL
);
```

- Save: `BEGIN; SELECT ... FOR UPDATE; check lock + version; write object key
  tenants/<tenant>/files/<fileId>/<version+1>; version++; COMMIT`. Don't hold the
  DB transaction during the object upload; reconcile orphaned object keys.
- Every query filters `tenant_id`. `claims.tenant` comes from our issuer, never
  the client. Real sharing grants replace `check file.tenantId === claims.tenant`.
- MongoDB possible, but needs atomic `findOneAndUpdate`, unique `(tenant,name)`,
  lock TTL documents; not a drop-in rename of Postgres queries. 
- **Cloudflare D1** possible for single-region; D1 is SQLite, `SELECT FOR UPDATE`
  doesn't apply; use D1 transactions/batch + app-level checks.

### S3 / R2 / COS + Blob adapters

Interface used above: `readVersion`, `writeVersion`, `write`, `read`, `deletePrefix`.
Object key `tenants/<tenant>/files/<fileId>/<version>`. `S3Storage` implements
S3-compatible output; `GridFsStorage` + `LocalFileStorage` implement it too.

- **S3** / **Cloudflare R2** / **MinIO** / **Tencent COS** — `PutObject`,
  `GetObject`, `ListObjectsV2`, `DeleteObjects`; immutable version keys.
  **Cloudflare R2** + COS 50 GB trial are relevant; no live bucket test yet.
  Requests/traffic can incur charges; check trial exclusions + free quotas.
- **Azure Blob** — native `@azure/storage-blob`, or Azure Blob S3-compatible API
  where available; not implemented.
- Keep public access off; only the WOPI host streams bytes.
- No streaming yet; bodies buffered in memory; 100 MB default.
- Concurrent version creation needs object-store reservation + DB reservation
  reconciliation; Mongo + GridFS relies on WOPI locks + repo version checks;
  horizontal scaling is not hardened.

### Scanning / hygiene

Malware scan before first open; extension + real MIME checks; per-tenant size /
file-type limits; version retention; async hard-delete of soft-deleted files;
audit events (who/when/version); rate limits; `DownloadAsPostMessage`, watermark,
comment-only / track-changes roles as needed.

## Azure mapping (when it arrives)

| Layer | Free-if-available Azure | Paid/production |
|---|---|---|
| App `app.` | Container Apps + Node; Azure App Service | Container Apps scaled; AKS later |
| Editor `edit.` | Linux VM **8 GB+ RAM**, 4 cores; cloudflared or public 80/443 | Azure VM + cloudflared; document-affinity LB |
| DB | Azure Database for PostgreSQL Flexible Server B1MS (32 GB) if promo active; Azure Cosmos DB + Mongo adapter | Postgres Flexible Server HA |
| Object storage | Blob Storage promo; Cloudflare R2; MinIO on VM | Blob Storage + private + immutable versions |
| Secrets | Key Vault | Key Vault + managed identity |
| Images | ACR (promo) or GHCR | ACR + private pulls |
| Auth | Entra External ID / B2C if available; built-in | Entra ID / OIDC + SSO |
| Email | Resend/Brevo/Cloudflare routing inbound + provider outbound | Same + verified domain |

Azure **free VM** shown (B2ts/B2ats, ~1 GB RAM for 12 months) is **not enough**
for coolwsd; use it only for the app or testing. `Azure Container Apps` cannot
run native coolwsd as a light serverless worker; `edit.` still needs a real VM.

## Site

Marketing + legal is live separately at `https://iteron.deeven.me`. 

## What is intentionally not complete

- **Persistence:** MongoDB + GridFS / local implemented; no migrations; no
  PostgreSQL adapter yet. In-memory remains for tests.
- **Object storage:** S3-compatible + GridFS + local; no streaming; WOPI bodies
  buffered in memory. S3 adapter mock-tested, not live-tested. Azure Blob not
  implemented. Scale needs live testing + concurrency reconciliation.
- **Scale correctness:** concurrent creation + object write + DB version
  reservation needs reconciliation before horizontal scaling; WOPI locks reduce
  but don't remove this requirement.
- Real per-tenant auth, user records, sharing, invites, session app; token
  *issuance* + optional Clerk verification are provided; no `App_TokenExpired`
  refresh endpoint yet. **Sharing + per-tenant policy checks are stubs.**
- `PUT_RELATIVE` basic create-copy; not full `SuggestedTarget` UTF-7 negotiation,
  `X-WOPI-OverwriteRelativeTarget`, `X-WOPI-Size`, `X-WOPI-FileConversion`.
- No `PUT_RELATIVE` `X-WOPI-ValidRelativeTarget` conflict suggestions beyond
  `name-1.ext`; no name-conflict check in `RenameFile`.
- No macros scanning; no `CheckFileInfo` extras (`TemplateSaveAs`, `WatermarkText`,
  `UserExtraInfo`, `FileNameMaxLength`, `DownloadAsPostMessage`, `CanOnlyComment`);
  keep `security.enable_macros_execution=false`.
- No test against a real built `coolwsd`; proof verified against upstream unit
  vector + generated keys. Full `build-image` editor image passed; runtime not
  tested against coolwsd.
- No billing / Stripe / tenant admin / rate limits.
- `X-WOPI-Timestamp` last-modified check is implemented only behind
  `options.enforceLastModifiedTimestamp` (Collabora uses `X-COOL-WOPI-Timestamp`).
