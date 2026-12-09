# Rebranded Collabora Online → SaaS: End-to-End Plan

Status: source cloned and audited. Nothing built or deployed yet.
Author: engineering reconnaissance, 2026-12-09.

## 0. Decisions locked on 2026-12-09

| Area | Decision |
|---|---|
| Shell | Custom WOPI host (no Nextcloud; avoids AGPL) |
| Build | GitHub Actions, image pushed to GHCR |
| Host | Hetzner (swap for AWS/GCP when compliance requires it) |
| Domain | `iteron.deeven.me` on Cloudflare (`deeven.me` zone); `app.` + `edit.` subdomains |
| Brand | Iteron Office kit installed (SVG logos, palette, Inter/JetBrains Mono); real domain + legal entity pending |
| Launch scope | Core MVP: web editor, storage, auth, billing |
| Tenancy | Pooled first; siloed enterprise add-on |
| Source policy | Build from source; never ship `code-brand` or Collabora binaries |

Phase 0 scaffold lives in this directory: `branding/`, `wopi/`, `build/`,
`infra/`, `scripts/`, `.github/workflows/build.yml`.

---

## 1. What is actually cloned

| Path | What it is | Size |
|---|---|---|
| `/home/deeven/collabora-online` | GitHub `CollaboraOnline/online` — now only a **meta repo**: Helm chart, Docker build recipe, issue tracker. | 848 KB |
| `/home/deeven/collabora-src` | GitHub `CollaboraOnline/online.mirror` — the **real monorepo**: `wsd/` (coolwsd server), `browser/` (editor frontend), `kit/`, `common/`, and `engine/` (the Collabora Office / LibreOffice core fork). | 2.3 GB (shallow) |

Upstream reality:
- Active development moved to **Gerrit**: `https://gerrit.collaboraoffice.com/online` (May 2026).
- GitHub is a read-only mirror + release artifacts.
- We should keep our own fork with two remotes:
  - `upstream` → `https://gerrit.collaboraoffice.com/online` (or the GitHub mirror)
  - `origin` → our private repo

Version in the tree: `coolwsd 26.04.7.0`.

---

## 2. Hard truths before we start (read this first)

### 2.1 This machine cannot build or run it

| Resource | This box | Needed to build online (fast path) | Needed to build engine from source |
|---|---|---|---|
| CPU | 2 cores (AMD E2-7015) | 4–8 vCPU | 8–16 vCPU |
| RAM | 3.2 GB | 8–16 GB | 32 GB (16 GB absolute minimum) |
| Disk | 839 GB free | ~30 GB | ~60–100 GB |
| Docker | **not installed** | required | required |
| sudo | **password required** | required to install Docker | required |

Building LibreOffice's engine is a multi-hour, memory-hungry compile. On this box it would thrash swap for hours and likely OOM. **We need a build server or CI before any real progress.** Cheapest path: GitHub Actions (free minutes for a private repo are limited but workable) or a Hetzner/Contabo box with 8 vCPU / 32 GB (~€40–80/mo).

### 2.2 Licensing — the good news and the traps

**Good news**
- `wsd/`, `browser/`, `kit/`, `common/` are **MPL-2.0** (file-level copyleft).
- `engine/` (LibreOffice fork) is **MPL-2.0 / LGPLv3**.
- `browser/branding/` is **Apache-2.0**, explicitly designed to be replaced.
- MPL-2.0 lets you: use commercially, modify, combine with proprietary code, and keep your own SaaS app closed — as long as you comply per-file for MPL files you distribute.

**Traps — these are the ones that sink projects**
1. **The `code-brand` / `collabora-online-brand` packages are NOT open source.** They ship Collabora's logos and CSS. Never install them. Build with `--disable-branding` / `nobrand=yes`, then apply **our own Apache-2.0 theme**.
2. **Trademarks are not licensed by MPL.** The branding README says the Collabora name and logos "must be removed from custom builds." Same for Nextcloud marks if we use their theme. We must scrub 977 files that mention "Collabora".
3. **Do not redistribute Collabora's binary packages** for the rebranded product. Their binaries carry "additional restrictions and a proprietary license." Build from **source** (or from Collabora's published *engine build assets*, which are artifacts of MPL source — see 2.3).
4. **Support-key build.** Commercial Collabora builds compile with `--enable-support-key`, which stamps a watermark if the key is missing/invalid. A plain source build has `ENABLE_SUPPORT_KEY` undefined, so `isSupportKeyEnabled()` is false and `MAX_CONNECTIONS`/`MAX_DOCUMENTS` default to **9999** (configure.ac). So a from-source build has **no watermark and no 10-doc limit** — the old CODE concurrency cap is not present in this configuration. Verify this with counsel, but technically it is clean.
5. **MPL source obligation.** Pure SaaS (no binary distribution) is not "distribution" under MPL in most jurisdictions, so you may not be forced to publish modifications. But the moment you ship an on-prem/self-hosted edition, you must publish the modified MPL files. **Recommendation: maintain a public source mirror of our fork from day one.** It removes the legal ambiguity, builds community trust, and costs nothing.
6. **AGPL if we use Nextcloud** as the shell: users interacting over the network must be offered the Corresponding Source. That's an obligation on the *whole combined work* if we modify it. If we want a closed SaaS shell, do **not** use Nextcloud as the product shell — build our own WOPI host.
7. **Fonts/dictionaries/templates** have their own licenses (OFL, Ubuntu Font License, etc.). We must ship a notices/SBOM page and audit `THIRDPARTYLICENSES`.
8. **Trademark clearance for our new name** is on us. Do a basic USPTO/EUIPO search before printing merch.

### 2.3 Two build paths

| | Fast path | Full path |
|---|---|---|
| Engine | Use Collabora's published `engine-main-assets.tar.gz` (MPL build artifacts) | Compile `engine/` ourselves |
| Build time | 30–60 min | 2–6 h |
| Reproducible / auditable | Medium | Full |
| Good for | MVP, early demos | Production, security-sensitive customers |

Start with the fast path, move to the full path before paid launch. The official recipe already supports the fast path: `docker/from-source-gh-action/`.

---

## 3. Target architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│  Customer browser                                                   │
│  ┌─────────────────────────┐      ┌──────────────────────────────┐  │
│  │  Our SaaS web app       │      │  Editor iframe               │  │
│  │  (dashboard, files,     │─────▶│  editor.<brand>.com          │  │
│  │   auth, billing)        │      │  /browser/dist/cool.html     │  │
│  └───────────┬─────────────┘      └──────────────┬───────────────┘  │
└──────────────┼───────────────────────────────────┼──────────────────┘
               │ HTTPS                             │ WSS + WOPI REST
               ▼                                   ▼
┌──────────────────────────────┐      ┌──────────────────────────────┐
│  Our API / WOPI host         │◀────▶│  coolwsd pool (N replicas)   │
│  - auth (OIDC/SAML)          │ WOPI │  - coolwsd                   │
│  - file metadata             │      │  - coolforkit per document   │
│  - CheckFileInfo/Get/Put     │      │  - seccomp sandbox           │
│  - locks, versions           │      └──────────────┬───────────────┘
│  - tenant isolation          │                     │
└───────┬──────────┬───────────┘                     │
        │          │                                 │
        ▼          ▼                                 ▼
   Postgres     Redis                        object storage (S3/MinIO)
   tenants,     sessions,                    original + versioned docs
   files,       doc→node
   billing      affinity
```

Key architectural facts:
- **coolwsd is the editor server, not the product.** It has no user accounts, no file list, no billing. It expects a **WOPI host** (our app) to own auth + storage.
- **Collaboration state is in-memory per coolwsd instance.** Two users on the same doc must hit the same instance. So we need **document-affinity routing** (hash on `WOPISrc` at the LB, or a `doc → node` map in Redis).
- **Each open document = one forked kit process.** Memory scales with concurrent *documents*, not seats. Idle docs unload after `idle_timeout_secs` (default 1 h).
- **Multi-tenancy**: coolwsd has no native tenant concept. Isolation options:
  - *Pooled* (cheap): one cluster, per-tenant subdomains, per-tenant buckets, strict `alias_groups` + proof key. Process-level document isolation only.
  - *Siloed* (enterprise): dedicated coolwsd pool/namespace per tenant. Stronger isolation, 3–5× cost.
  - Start pooled; offer siloed as an enterprise add-on.

### 3.1 The shell decision (biggest fork in the road)

| Option | Speed | Control | License risk | Verdict |
|---|---|---|---|---|
| **A. Nextcloud + richdocuments** | Fastest (days) | Low (their UX/branding) | AGPL network obligation | Good for internal demo only |
| **B. Custom WOPI host** (Next.js/Go + S3 + Postgres) | 2–4 weeks | Full | None (our code) | **Recommended for SaaS** |
| **C. Reuse Iteron's web shell** as the front end, COOL as engine | Medium | High | None | Interesting hybrid — see 3.2 |

### 3.2 Note on your existing `ibis-office` / Iteron

There is a Rust office suite at `/home/deeven/ibis-office` (Iteron, v0.8.0, GPUI + WASM). It is a *different engine* with far less DOCX/XLSX fidelity than LibreOffice. Two sane plays:
- **Short term:** use COOL as the rendering/editing engine behind a new SaaS shell. Fastest route to a sellable product.
- **Long term:** keep Iteron as a native/offline client or a differentiated lightweight editor, and let COOL power the "full fidelity" tier. Don't try to merge the engines.

I need your call on whether Iteron is in scope for this product or a separate track.

---

## 4. Rebranding map (exact places to change)

| Area | Files / mechanism |
|---|---|
| Editor theme + product name | Create `browser/branding/themes/<brand>/branding.js` + `images/`; build with `--enable-branding=<brand>` or `--with-app-branding=<dir>`. Base it on the Apache-2.0 `browser/branding/` sources. |
| Runtime name/URL | `coolwsd.xml`: `brandProductName`, `brandProductURL` (also `browser/src/main.js` document title). |
| Logos/favicon | `browser/branding/themes/<brand>/images/`, `favicon.ico`, `browser/images/` |
| Welcome screen | `browser/welcome-slideshow/` (`welcome-slideshow.odp`, `welcome.svg`) — replace or disable. |
| Package/binary names | `configure.ac` `AC_INIT`, `coolwsd.service` `Description=`, `debian/`, `coolwsd.spec.in`, `docker/` labels. |
| About dialog | `themes/.../branding.js` (`lokit-version`, "built on" link), `browser/src/...` |
| UI strings | ~977 files contain "Collabora" across `browser/src`, `wsd`, `kit`, `common`. Script a replace + manual review; do not blind-sed license headers. |
| Default config/examples | `coolwsd.xml.in` (help URLs, example hosts), `discovery.xml`, docs. |
| Legal notices | `THIRDPARTYLICENSES`, `CODA-THIRDPARTYLICENSES.html`, `SBOM.md` → our own notices page. |
| Metadata | User-Agent, log banners, admin console title, error messages. |

Strategy: **never edit upstream files in place where a theme/overlay exists.** Keep brand deltas in `browser/branding/themes/<brand>/` and a thin patch set, so upstream rebases stay cheap.

---

## 5. What I need from you

Reply inline; check what you have.

### A. Blocking decisions
- [ ] **Product name** (and domain). Must not be confusingly similar to "Collabora".
- [ ] **Shell**: Nextcloud (fast demo) vs custom WOPI host (recommended) vs Iteron shell.
- [ ] **Tenancy**: pooled vs siloed vs both.
- [ ] **Hosting**: which cloud/region (Hetzner? AWS? GCP? on-prem?) and data-residency needs.
- [ ] **Launch scope**: MVP = web editor + storage + auth + billing. Which of these are in: mobile apps, offline, real-time AI, SSO/SAML, guest links, version history, e-signature, integrations (Drive/Dropbox/OneDrive/Slack)?
- [ ] **Timeline and budget** (infra + your time).
- [ ] Confirm we build from **source** and publish our fork (MPL-clean path).

### B. Accounts, credentials, access
- [ ] GitHub/GitLab org + repo write access (or permission to create them).
- [ ] Container registry (GHCR / Docker Hub / ECR).
- [ ] Cloud account with permission to create VMs, buckets, Postgres, Redis, LB, DNS records.
- [x] Domain registrar + DNS access — `deeven.me` is on Cloudflare (`liberty`/`tim` NS); we use `iteron.deeven.me`.
- [ ] Stripe or Paddle account (test keys first).
- [ ] Transactional email (Postmark / SES / Resend) + sending domain.
- [ ] Object storage (S3 / R2 / MinIO) — or let me provision.
- [ ] Auth provider (Keycloak self-hosted, Auth0, Clerk, or build with OIDC).
- [ ] Monitoring (Sentry, Grafana Cloud) — optional but strongly advised.
- [x] CDN/WAF — Cloudflare zone `deeven.me` (proxied app, tunnel or A record for `edit`).
- [ ] SSH access to the build box, **or** a cloud account where I can create one. (This box can't build — see 2.1.)
- [ ] sudo password for this box **if** you want Docker installed here (not recommended for builds; fine for light dev).

### C. Brand assets
- [ ] Logo SVG (full + icon-only, light/dark variants).
- [ ] Wordmark + tagline.
- [ ] Favicon / app icon (512×512, 192×192, .ico).
- [ ] Colour palette (hex) and typography (fonts must be web-licensed; we can substitute OFL fonts).
- [ ] Legal entity name + copyright line for the About box.
- [ ] Marketing/support/privacy/terms URLs.
- [ ] Optional: onboarding slides, email templates.

### D. Product/commercial inputs
- [ ] Expected concurrent editors at launch and at 12 months.
- [ ] Max file size and file types (Office + PDF + ODF?).
- [ ] Pricing model: per seat / per active user / per concurrent editor / storage tiers.
- [ ] Free tier? Trial length? Guest/anonymous links?
- [ ] SSO requirement: Google, Microsoft, SAML, SCIM?
- [ ] Compliance: GDPR, HIPAA, SOC 2, data residency, audit log retention.
- [ ] Backup/retention/RPO/RTO expectations.
- [ ] Support SLA you intend to sell.

### E. Legal/content I need you to own (I can draft, you approve)
- [ ] Trademark clearance for the new name.
- [ ] Terms of Service, Privacy Policy, DPA, cookie policy.
- [ ] License notices / third-party attributions page.
- [ ] Decision on publishing our fork's source (recommended: yes).
- [ ] Lawyer review of MPL/LGPL/AGPL posture (especially if Nextcloud is involved).

### F. Technical inputs
- [ ] Preferred stack for the SaaS shell (I default to Next.js + Postgres + S3, or Go if you prefer).
- [ ] Existing auth/user system to integrate with, if any.
- [ ] Existing billing/CRM, if any.
- [x] Domain/subdomain layout: `iteron.deeven.me` (site), `app.iteron.deeven.me` (WOPI host), `edit.iteron.deeven.me` (coolwsd), `api.iteron.deeven.me` (future).
- [ ] Whether customers can bring their own storage (S3 keys) or we host everything.

---

## 6. Phased plan and estimates (one experienced dev + me)

| Phase | Scope | Duration | Exit criteria |
|---|---|---|---|
| **0. Foundations** | Decisions above; provision build box/CI; fork + registry; brand theme skeleton; legal docs drafted | 2–4 days | Build box works, repo/CI green, brand assets received |
| **1. Clean source build** | Build unmodified-from-source, un-branded image; run locally; verify DOCX/XLSX/PPTX editing; set proof key, TLS, admin | 3–5 days | One document opens/edits/saves through a stub WOPI host |
| **2. SaaS shell MVP** | Custom WOPI host: auth, uploads, file list, CheckFileInfo/Get/Put/Lock, share links, Postgres, S3, tenant model | 2–3 weeks | Two users co-edit the same doc; refresh preserves state |
| **3. Rebrand** | Theme, name, strings, welcome, about, metadata, package names, notices page | 1 week | Zero "Collabora" strings in UI/config; brand QA pass |
| **4. Billing + quotas** | Stripe plans, seat/concurrency metering, storage quotas, invoices, dunning | 1–2 weeks | Test-mode subscription → access provisioning works |
| **5. Hardening + scale** | Affinity LB, WAF, rate limits, seccomp, macro lockdown, SSRF allow-list, virus scan, backups, metrics/alerts, load test | 2–3 weeks | 2× launch load with p95 latency target; DR restore tested |
| **6. Beta + launch** | Onboarding, docs, support flow, incident runbook, pricing page | 1–2 weeks | 10 design-partner tenants live |

**Realistic MVP: 7–10 weeks.** Full commercial launch: 3–4 months. Anyone promising "rebrand in a weekend" is underestimating the WOPI host and hardening, not the logo swap.

### Sizing rule of thumb (validate by load test)
- coolwsd baseline: ~200–400 MB per replica.
- Each open document (kit): ~100–300 MB, more for huge spreadsheets.
- Plan ~1 vCPU + 1.5–2 GB RAM per **5–8 concurrent documents**, plus headroom.
- MVP: 3× (4 vCPU / 8 GB) editor replicas + 1 app node (4 vCPU / 8 GB) + managed Postgres + object storage ≈ **€100–250/mo**.
- 100 concurrent editors: 3–4× (8 vCPU / 16–32 GB) editor nodes.

---

## 7. Security & compliance checklist (do not skip)

- [ ] TLS everywhere; HSTS; secure cookies.
- [ ] WOPI **proof key** generated once, stored in a secret, shared by all replicas.
- [ ] `storage.wopi.alias_groups` locked to our host only; `server_name` set.
- [ ] `net.lok_allow` allow-list (prevents documents from SSRF-ing internal services).
- [ ] `security.enable_macros_execution=false` by default (offer as enterprise opt-in with warnings).
- [ ] `enable_metrics_unauthenticated=false`; protect `/cool/adminws`.
- [ ] CSP `frame_ancestors` limited to our app domain.
- [ ] Container: non-root, read-only FS, dropped caps (only the documented `coolforkit`/`coolmount` caps), seccomp profile from `docker/cool-seccomp-profile.json`.
- [ ] Upload scanning (ClamAV/ICAP) before storage; file-type/size validation.
- [ ] Rate limiting + per-tenant quotas at the edge.
- [ ] Audit logging (who opened/edited/downloaded what).
- [ ] Backups: object storage versioning + Postgres PITR; restore drill.
- [ ] Patch cadence: track Collabora/LibreOffice CVEs; rebuild monthly at minimum.
- [ ] Telemetry off; document data never leaves the region.

---

## 8. Immediate next steps I can take now (no answers needed)

1. Create our fork scaffold and a `branding/` overlay directory with a placeholder theme.
2. Write the minimal WOPI host spec + OpenAPI contract (so the shell work can start in parallel).
3. Write the Docker/CI build recipe that pins the source commit and builds `--disable-branding`.
4. Produce a full inventory of every "Collabora" string/file and classify: theme overlay vs patch vs docs.
5. Draft the license-notices page and the MPL compliance note.
6. Prepare a `docker-compose` local dev stack (coolwsd + Postgres + MinIO + stub host) ready for the day Docker exists.

**Blocked until you answer:** actual build (needs a build box), branding (needs assets/name), hosting (needs cloud account), billing (needs Stripe), and any customer-facing launch.

---

## 9. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| Underestimating WOPI host work | Timeline slips 2–4 weeks | Use a proven stub, keep scope tight |
| Document affinity not designed | Users on same doc don't see each other | Route by `WOPISrc`; track doc→node |
| Memory blowups on huge spreadsheets | OOM, dropped sessions | Per-doc memory limits, quotas, load tests |
| Upstream drift (Gerrit) | Painful rebases | Keep brand as overlay + small patch set; pin commits |
| Trademark/MPL mistake | Takedown / legal cost | Source build, no brand packages, notices page, counsel review |
| Security incident via document content | Reputation | SSRF allow-list, macros off, sandbox, scanning, WAF |
| Solo-dev bus factor | Stall | Document runbooks; CI/CD from day one |

---

## 10. One-line summary

We can legally fork and rebrand Collabora Online (MPL-2.0) and sell it as SaaS, **provided** we build from source, never ship Collabora's proprietary `code-brand` package or binaries, remove all Collabora/Nextcloud marks, and publish our MPL modifications. The hard work is not the logo — it is the WOPI host, multi-tenant isolation, document-affinity scaling, billing, and security hardening. Give me a name, brand assets, a cloud/build box, and the shell decision, and I can start Phase 0 immediately.
