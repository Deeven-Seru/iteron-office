# Iteron Office app

Next.js 16 + React 19 + **Clerk** authentication/organizations + **MongoDB** +
**GridFS** through `../wopi-host`. Coolwsd at `EDITOR_URL`.

## Run

```bash
npm ci
```

```bash
# app/
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
MONGODB_URI=mongodb+srv://...
MONGODB_DB=iteron
WOPI_HOST_URL=http://127.0.0.1:3001
APP_URL=http://localhost:3000
EDITOR_URL=https://edit.iteron.deeven.me
npm run dev
```

```bash
# wopi-host/ on another terminal
AUTH_PROVIDER=clerk
CLERK_SECRET_KEY=...             # same Clerk app
CLERK_AUTHORIZED_PARTIES=http://localhost:3000,https://app.iteron.deeven.me
WOPI_TOKEN_SECRET=...            # openssl rand -hex 32
WOPI_REQUIRE_PROOF=true
MONGODB_URI=...
MONGODB_DB=iteron
STORAGE_DRIVER=gridfs
APP_URL=http://localhost:3000
EDITOR_URL=...
node src/server.mjs
```

Production `APP_URL=https://app.iteron.deeven.me`; `POST_MESSAGE_ORIGIN` in
WOPI = `APP_URL`. Pinned production DNS + TLS.

## Features

- Clerk sign-in / sign-up, `UserButton`, `OrganizationSwitcher`
- Organization or personal `tenantId`; Clerk `sub` user id
- Blank **DOCX / XLSX / PPTX / ODT / ODS / ODP**; text/template; `.txt`
- Upload existing Office / ODF / PDF / CSV / text files (per extension/type
  checks; **no malware scan yet**; PDF upload doesn't mean PDF editing)
- List accessible files; create; open readonly/edit; fullscreen; embedded coolwsd
- **Per-file sharing:** owner + explicit **viewer/editor** grants to Clerk user
  ids or organization id; expiry supported in data + checks; revoke
- Server-computed permissions; `mode=readonly` can only narrow
- `POST /api/editor-token` re-checks current sharing
- **WOPI rechecks** sharing + role on CheckFileInfo / GetFile / PutFile /
  locks / rename / delete / PutRelative; CheckFileInfo reports current rights
- Immutable versions in GridFS **or S3-compatible storage**; atomic `version++`
  checks in Mongo repo
- postMessage **`origin` check**; `App_TokenExpired`, `App_Saved`, `File_Rename`,
  `UI_Close`, `Document_Loaded`; `Referrer-Policy: no-referrer`; no-store APIs
- `/wopi/*` rewrites to `WOPI_HOST_URL`, preserving raw query/proof flow
- `/healthz` rewrite

## Not complete

- Clerk invite-by-email + user directory (share requires Clerk **user id**)
- `Share` conflict/role history, comments moderation, audit UI
- Name conflicts; hard delete; retention; scanner; quotas; per-tenant policy
- `PUT_RELATIVE` full contract; Azure Blob; streaming; horizontal concurrency;
  S3 adapter mock-tested but not live-tested
- Billing; admin console; production ops; observability
- No test against real coolwsd; editor image built separately

Blank templates in `templates/` came from upstream untitled templates; metadata
references to other office suites were removed. License notices retained.
