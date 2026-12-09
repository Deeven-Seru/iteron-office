# Clerk authentication

`src/clerk-auth.mjs` reuses **Clerk**; it copies no Clerk, Twenty, Nextcloud, or
Collabora source. Clerk remains a separate service. The WOPI host still verifies
our own short-lived, file-scoped `access_token` for every editor request; Clerk
is only used to verify **who the app user is** and which workspace/tenant they
belong to.

## Install + enable

```bash
cd wopi-host
npm i @clerk/backend          # tested against @clerk/backend 3.37.0
```

```bash
AUTH_PROVIDER=clerk

# Dashboard-selected application (user supplied): app_3NEaOJMSkDW7EGV6CjkMNeqr4uq
CLERK_APP_ID=app_3NEaOJMSkDW7EGV6CjkMNeqr4uq

# Backend verification
CLERK_SECRET_KEY=sk_test_...          # or sk_live_...
# OR networkless verification with Clerk Dashboard JWT public key:
CLERK_JWT_KEY="-----BEGIN PUBLIC KEY-----..."

# Frontend apps also need:
CLERK_PUBLISHABLE_KEY=pk_test_...     # or pk_live_...

CLERK_AUTHORIZED_PARTIES=https://app.iteron.deeven.me,http://localhost:3000
CLERK_ISSUER=https://<your-clerk-frontend-api>.clerk.accounts.dev   # optional explicit issuer
CLERK_API_URL=https://api.clerk.com   # optional Backend API base
CLERK_WEBHOOK_SECRET=whsec_...        # only when verifying webhooks

APP_URL=https://app.iteron.deeven.me
EDITOR_URL=https://edit.iteron.deeven.me
WOPI_TOKEN_SECRET=$(openssl rand -hex 32)
WOPI_TOKEN_TTL_SECONDS=900
```

**Never expose `CLERK_SECRET_KEY`, `WOPI_TOKEN_SECRET`, or `CLERK_WEBHOOK_SECRET`
to browser code.** Set repo/platform secrets, not `VITE_*`, `NEXT_PUBLIC_*`, or
checked-in env files. Only `CLERK_PUBLISHABLE_KEY` is browser-safe.

## Server API

```http
POST https://app.iteron.deeven.me/auth/wopi-token
Authorization: Bearer <Clerk session token>
Content-Type: application/json

{ "fileId": "f_...", "permissions": ["read","write","rename","delete","write_relative"] }
```

Response:

```json
{
  "access_token": "<WOPI JWT>",
  "access_token_ttl": 1796816067000,
  "editorUrl": "https://edit.iteron.deeven.me/browser/dist/cool.html?WOPISrc=...&access_token=...&lang=en&permission=edit",
  "wopiSrc": "https://app.iteron.deeven.me/wopi/files/f_...",
  "identity": { "userId": "user_...", "tenantId": "org_...", "name": "Ada", "orgId": "org_..." }
}
```

- `permissions` is filtered to known WOPI permissions; it is **not** proof of
  permission. Real sharing checks + per-tenant policy must verify what this user
  may read/write/rename/delete; currently the check is workspace membership +
  repo access scaffolding.
- `fileId` must already exist. `file.tenantId` must equal Clerk `org_id`, or
  Clerk `sub` for a personal workspace. **`tenantId` override exists in the
  library API, but the HTTP route does not accept a tenant id from the browser.**
- `claims.tenant`, `claims.sub`, `claims.file`, `claims.perms` are then used by
  the WOPI layer; the browser cannot choose them.
- Responses are `Cache-Control: no-store`.

## Identity mapping

```text
Clerk sub                 -> WOPI sub
Clerk org_id              -> WOPI tenant      (or Clerk sub for personal)
Clerk azp                 -> authorized party checked by @clerk/backend
Clerk sid                 -> session id (app session tracking / revocation)
Clerk org_role            -> app role checks (not automatically WOPI perms)
Clerk org_permissions     -> app permission checks (not automatically WOPI perms)
Clerk first_name/last_name -> display name (or custom `name`, or Backend API profile)
Clerk email               -> app profile (often not in default session token;
                             fetched from Backend API when secretKey is set,
                             or added as a custom claim)
```

Enable **Clerk Organizations** for multi-tenant workspaces; create an org and
invite teammates. Map `org_id`, not a client-supplied workspace name. Filter
every DB query + object-storage key on `tenant`. Personal workspaces can use
`sub`, but shared documents need an org/team id.

## What Clerk does / doesn't replace

**Clerk handles:** sign-in / sign-up, sessions, MFA, password reset, OAuth,
organization invites/membership, SSO depending on Clerk plan, user directory,
webhooks for sync, session revocation.

**We still implement:** file ownership, sharing grants, per-tenant policy,
document permissions, WOPI locking + versions, object storage, audit log,
malware scan, session-side app authorization. We don't trust `org_role` or a
requested `permissions` list without checking our own sharing records.

## Frontend (separate Next.js app)

The user selected **Next.js** in Clerk. My `wopi-host` server itself is
framework-free Node, not Next.js. A new Next.js app would use Clerk's current
Next.js SDK, **not** my `clerk-auth.mjs`. Basic shape:

```bash
npx -y clerk@latest init --app app_3NEaOJMSkDW7EGV6CjkMNeqr4uq --framework next
npm i @clerk/nextjs
```

```tsx
// app/layout.tsx
import { ClerkProvider } from '@clerk/nextjs'
export default function Layout({ children }: { children: React.ReactNode }) {
  return <ClerkProvider><html><body>{children}</body></html></ClerkProvider>
}
```

```tsx
import { SignInButton, SignUpButton, Show, UserButton } from '@clerk/nextjs'
<Show when="signed-out"><SignInButton /><SignUpButton /></Show>
<Show when="signed-in"><UserButton /></Show>
```

Add `OrganizationSwitcher` for teams. Middleware / route protection, callbacks,
and `Suspense` requirements must match the Clerk version's current quickstart;
don't scaffold over an existing app. (My repo already has content, so don't run
`clerk init` into it.)

In the browser:

```ts
import { useAuth } from '@clerk/nextjs'
const { getToken } = useAuth()
const sessionToken = await getToken()
const res = await fetch('/auth/wopi-token', {       // or call app.iteron.../auth...
  method: 'POST',
  headers: { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' },
  body: JSON.stringify({ fileId, permissions: ['read','write'] }),
})
```

## Clerk webhooks (optional sync)

`verifySvixWebhook({ headers, body, secret })` verifies Clerk's Svix signature.
Requirements:

- raw, unparsed request body
- `svix-id`, `svix-timestamp`, `svix-signature`
- `CLERK_WEBHOOK_SECRET` (`whsec_...`)
- reject stale timestamps; return `4xx`, don't run side effects on failure
- idempotent processing keyed by webhook id

Relevant events: `user.created`, `user.updated`, `user.deleted`,
`organization.created`, `organization.updated`, `organization.deleted`,
`organizationMembership.created`, `organizationMembership.updated`,
`organizationMembership.deleted`, `session.revoked`. Register
`https://app.iteron.deeven.me/webhooks/clerk`. **No webhook route is mounted
yet.** 

## What's already tested

- Clerk `verifyToken` option forwarding + error handling
- `sub`, `sid`, `azp`, `org_id`, `org_role`, `org_permissions`, `email`, name
- personal vs organization tenant + explicit tenant + friendly-name handling
- Backend API primary email + name
- WOPI issuance: `iss`, `aud`, `sub`, `tenant`, `file`, `perms`, `iat`, `exp`,
  `jti`, custom TTL + name
- Clerk `@clerk/backend` verification against generated RS256 Clerk-shaped
  token + PEM key + `azp`, `issuer`, `org_id`, `cat`, `sid` + session `cat`
- Svix verification against generated **and** actual `svix` output; forged,
  stale, missing, wrong-secret, multi-signature cases

---

# What I need from you

You said Clerk is available. **Do not paste secret keys in chat.** Set these in a
secure environment or platform secret store. Safe to share in chat: Clerk app
id, frontend API **hostname**, app domain, which instance (development or
production), whether Organizations is on, and which sign-in methods + callbacks
to configure.

```text
CLERK_SECRET_KEY=sk_test_...          # test instance first
CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_APP_ID=app_3NEaOJMSkDW7EGV6CjkMNeqr4uq
CLERK_AUTHORIZED_PARTIES=https://app.iteron.deeven.me,http://localhost:3000
CLERK_WEBHOOK_SECRET=whsec_...       # optional
```

To let me `npx -y clerk@latest env pull`, you must:

1. Confirm this repo should use the Dashboard-selected app
   `app_3NEaOJMSkDW7EGV6CjkMNeqr4uq` (not another app/workspace).
2. Run `npx -y clerk@latest auth login` yourself, **or** provide a scoped
   CLI/MCP authorization; don't paste a CLI session token.
3. Confirm whether keys are `pk_test_`/`sk_test_` or `pk_live_`/`sk_live_`.
4. Confirm `https://app.iteron.deeven.me` + `http://localhost:3000` are allowed.
5. Confirm sign-in/sign-up methods (email, OAuth, SSO) + Organizations.
6. Confirm app is Next.js **as a separate SaaS app**, or accept my framework-
   free Node WOPI server + separate Next.js frontend.

**Free tier check:** Clerk's Free plan may not include some advanced features
(MFA/SSO/organizations depending on current plan). Verify current Clerk Free
limits; Student Pack doesn't necessarily unlock paid-plan features. Free test
keys can still validate session verification.

## Twenty CRM on this disk

I checked `/home/deeven/vigilant`. It is **Twenty CRM**, not 20 separate CRMs.
Its server auth is under `packages/twenty-server/src/engine/core-modules/auth`
and `token`, in **AGPL-3.0** `twenty-server`, plus commercial `@license
Enterprise` files. Reusable interfaces include `getLoginTokenFromCredentials`
(`email`, `password`, `origin`, `captchaToken`, `locale`) → `loginToken`,
`getAuthTokensFromLoginToken(loginToken, origin)` →
`accessOrWorkspaceAgnosticToken`, `currentUser`, workspace SSO **OIDC + SAML**,
Google + Microsoft OAuth, and API keys. Some `twenty-shared` / `twenty-ui` /
SDK packages are separately **MIT**, but auth itself isn't in those packages.

Twenty's added permission permits applications that use its published GraphQL /
REST APIs / webhooks and **do not incorporate or modify Twenty source**; it
isn't blanket permission to copy AGPL auth code into this project. **Since
Clerk is available, this Clerk adapter is the simpler independent path.** A
Twenty adapter can call an unmodified Twenty instance over GraphQL; copying
Twenty auth source isn't assumed or permitted.
