# Cloudflare setup — `iteron.deeven.me`

Zone: **`deeven.me`** (already delegated to Cloudflare: `liberty.ns.cloudflare.com`,
`tim.ns.cloudflare.com`). We only need records under the `iteron` label; we never
touch the apex or unrelated hosts.

## Hostnames

| Host | Purpose | Ingress |
|---|---|---|
| `iteron.deeven.me` | marketing / landing | proxied → app |
| `www.iteron.deeven.me` | redirect to apex | proxied → app |
| `app.iteron.deeven.me` | WOPI host (SaaS app) | proxied → app |
| `edit.iteron.deeven.me` | coolwsd / editor + WebSockets | see below |
| `api.iteron.deeven.me` | future public API | proxied → app |
| `status.iteron.deeven.me` | status page (later) | external CNAME |

## Two ingress models

### A. Cloudflare Tunnel (recommended for the editor)

No public IP, no open ports, TLS terminated at Cloudflare, origin hidden. Works
from a Hetzner box behind NAT and survives IP changes.

On the origin box:

```bash
cloudflared tunnel login                 # one-time, in a browser
cloudflared tunnel create iteron
cloudflared tunnel route dns iteron edit.iteron.deeven.me
cloudflared tunnel route dns iteron app.iteron.deeven.me

# ~/.cloudflared/config.yml
cat > ~/.cloudflared/config.yml <<'YAML'
tunnel: iteron
credentials-file: /home/office/.cloudflared/<UUID>.json
ingress:
  - hostname: edit.iteron.deeven.me
    service: http://127.0.0.1:9980
  - hostname: app.iteron.deeven.me
    service: http://127.0.0.1:3000
  - service: http_status:404
YAML

sudo cloudflared service install     # systemd, starts on boot
```

`cloudflared` sets `Host` to the public hostname and forwards WebSocket upgrades,
so coolwsd's `server_name` and the proof-key URI stay correct.

### B. Direct A/AAAA records

If the box has a stable public IPv4:

| Type | Name | Content | Proxy |
|---|---|---|---|
| A | `iteron` | `<origin-ipv4>` | Proxied |
| A | `app` | `<origin-ipv4>` | Proxied |
| A | `edit` | `<origin-ipv4>` | **DNS only** (see limits) |
| CNAME | `www` | `iteron.deeven.me` | Proxied |
| CNAME | `api` | `iteron.deeven.me` | Proxied |

## Why `edit` may need to be grey-clouded

Cloudflare's proxy is excellent for the app, but the editor has three traits
that make a proxy risky on Free/Pro:

1. **Upload limit** — plan-dependent (100 MB on Free). WOPI `PutFile` of a large
   deck will fail at the edge before it reaches us.
2. **Long requests** — a slow save can exceed the 100 s origin read timeout.
3. **Large WebSocket frames / long idle** — usually fine, but any edge hiccup
   drops a live collaboration session.

Options, in order of preference:

- **Tunnel + DNS-only is not possible** (tunnels are always proxied), so if you
  want the tunnel *and* big uploads, use a paid plan with the higher cap, or
  split: proxy the app, grey-cloud `edit` and give it a public IP/port 443.
- **Grey-cloud `edit`** (DNS only) with a direct A record and Let's Encrypt or a
  Cloudflare **Origin CA** certificate on the origin. This is the safest for
  large files today.
- Keep `edit` proxied only if you enforce a tenant file-size limit below the
  plan cap (e.g. 50 MB on Free) and accept the timeout.

Our default: **tunnel for `app`/site, grey-cloud `edit`** once the box has a
public IP; until then, run everything through the tunnel and cap uploads.

## TLS

- Proxy mode: SSL/TLS mode **Full (strict)**. Install a **Cloudflare Origin CA**
  cert on the origin (15-year, no renewal) or run Let's Encrypt with **DNS-01**
  so the cert exists before the first request.
- Grey-cloud `edit`: Let's Encrypt HTTP-01 works once port 80 is reachable.
- Enable **Always Use HTTPS**, **Automatic HTTPS Rewrites**, minimum TLS 1.2.

## Settings that matter for an office editor

| Setting | Value | Reason |
|---|---|---|
| WebSockets | On (default) | collaboration channel `/cool/...` |
| Rocket Loader | **Off** | rewrites/defers scripts, breaks the editor bundle |
| Mirage / Polish | Off for `edit` | image rewriting can corrupt canvas assets |
| Email Obfuscation | Off | mangles JS strings containing `@` |
| Cache — `/wopi/*` | Bypass | authenticated, per-user |
| Cache — `/cool/*`, `/hosting/*` | Bypass | tokens, discovery, proof key |
| Cache — `/browser/dist/*` | Cache (immutable hashed assets) | fast first paint |
| Cache — `/loleaflet/*` | Bypass or short TTL | versioned with the image |
| Browser Cache TTL | 4 h | balance |
| Brotli | On | editor bundle is large |

Add a **Cache Rule** for `edit.iteron.deeven.me`:

```
(http.request.uri.path matches "^/(wopi|cool|hosting)/" or
 http.request.uri.path eq "/browser/dist/cool.html")
→ Bypass cache
```

## Email

**Cloudflare Email Routing is enabled**; verified destination
`<your-verified-inbox>`. Added `iteron` MX (`route1/2/3.mx.cloudflare.net`) and
forwarding rules for `hello@`, `support@`, `security@`, `privacy@`, `billing@`
and `legal@iteron.deeven.me`. `privacy@`/`legal@` etc. are used by the site's
contact links.

When we add a transactional provider (Resend/Postmark/SES) for *outbound* mail,
add its SPF/DKIM on a separate sending domain and a `_dmarc` policy. Do not put
the provider in front of inbound mail until those records are verified.

## R2 instead of S3 (optional, recommended)

Cloudflare R2 is S3-compatible with zero egress fees, which suits document
storage. Keep MinIO for local dev.

**Status (2026-12-09): R2 is NOT enabled on this account.** Calls to
`/accounts/{id}/r2/buckets` return `10042: Please enable R2 through the Cloudflare
Dashboard`. S3-compatible access keys were created, but there is nothing to
connect to. **Enable R2 in the dashboard** (one-time; may require a payment
method; free tier = 10 GB, 1M Class A + 10M Class B ops/month), then I can run
the rest automatically. R2 account id `<cloudflare-account-id>`, endpoint
`https://<cloudflare-account-id>.r2.cloudflarestorage.com`, region `auto`.

Once enabled:

1. Create buckets `iteron-docs-prod` and `iteron-docs-dev`.
2. (Optional) Grant an API token Object Read & Write on those buckets only.
3. Point the WOPI host at the endpoint; set `R2_ACCESS_KEY_ID` /
   `R2_SECRET_ACCESS_KEY` (already staged locally; **not** in the repo).
4. CORS on the bucket only if the browser uploads directly; WOPI uploads go
   through our server.

We do not need R2 for the marketing site — that runs on Cloudflare Pages.

## What I need to act

Either:

1. A Cloudflare **API token** scoped to `Zone:Read` + `DNS:Edit` for `deeven.me`
   (add `Account:Tunnel:Edit` if we use tunnels), stored as `CLOUDFLARE_API_TOKEN`
   in the build environment. Then:

   ```bash
   CLOUDFLARE_API_TOKEN=... ORIGIN_IP=<server-ip> ./scripts/cloudflare-dns.sh
   ./scripts/verify-domain.sh
   ```

   `DRY_RUN=1` prints the changes first. `EDIT_PROXIED=true` proxies the editor
   (only if uploads stay under the plan cap). Or
2. You run `cloudflared tunnel login` once on the origin box and tell me the
   tunnel name/UUID; or
3. You create the records above by hand and I verify with `dig`.

## Verification

```bash
dig +short iteron.deeven.me
dig +short app.iteron.deeven.me
dig +short edit.iteron.deeven.me

curl -sI https://edit.iteron.deeven.me/hosting/discovery
curl -s  https://edit.iteron.deeven.me/hosting/discovery | head
```

The discovery response must contain `<proof-key .../>` and a `<urlsrc>` whose
`WOPISrc` points at `https://app.iteron.deeven.me/wopi/files/...`.
