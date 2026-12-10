# Azure deployment (when access is available)

**Provisioning blocked in this session:** `az login --use-device-code` returned
`AADSTS530035` (blocked by security defaults); account `deevenseru12@gmail.com`
has **no Azure subscriptions**. No resources were created. **Do not delete or
modify existing Azure resources.**

## Required VM

```text
Ubuntu 24.04
8 GB RAM minimum; 16 GB preferable
4 cores; 40 GB disk
sudo + Docker + SSH
cloudflared (or public IP + inbound 80/443)
```

Suggested size **B4ms** (or B2ms if testing); Azure Free ~1 GB VMs are too small.
Use student credit; verify regional quota + Free plan boundaries.

```bash
az login
az group create -n iteron-rg -l <region-with-quota>
az vm create -n iteron-office -g iteron-rg \
  --image Ubuntu2404 --size Standard_B4ms \
  --admin-username office --generate-ssh-keys
```

## Network

Cloudflare zone `deeven.me`; create only missing `app.iteron` + `edit.iteron`
records; **leave `iteron` Pages + `www.iteron` + email MX intact.**

**Cloudflare Tunnel** (recommended; no inbound public ports):

```bash
cloudflared tunnel login
cloudflared tunnel create iteron
cloudflared tunnel route dns iteron app.iteron.deeven.me
cloudflared tunnel route dns iteron edit.iteron.deeven.me
```

```yaml
# ~/.cloudflared/config.yml
tunnel: iteron
credentials-file: /home/office/.cloudflared/<UUID>.json
ingress:
  - hostname: app.iteron.deeven.me
    service: http://127.0.0.1:3000
  - hostname: edit.iteron.deeven.me
    service: http://127.0.0.1:9980
  - service: http_status:404
```

```bash
sudo cloudflared service install
```

**Public IP alternative:** `app` + `edit` A records; Caddy `infra/Caddyfile.prod`;
inbound 80/443. Document affinity required for collaboration.

## Containers

```bash
sudo apt-get update
sudo apt-get install -y docker.io
sudo usermod -aG docker "$USER"
```

```bash
git clone https://github.com/Deeven-Seru/iteron-office.git
cd iteron-office
IMAGE=ghcr.io/deeven-seru/iteron-office:<pinned-sha>
sudo docker login ghcr.io        # read:packages if package is private
sudo docker pull "$IMAGE"
```

## Coolwsd

```bash
sudo docker create --name office-tmp "$IMAGE"
sudo docker cp office-tmp:/etc/coolwsd/coolwsd.xml ./coolwsd.orig.xml
sudo docker rm office-tmp

python3 scripts/configure-coolwsd.py \
  --input ./coolwsd.orig.xml --output ./coolwsd.prod.xml \
  --server-name https://edit.iteron.deeven.me \
  --wopi-host https://app.iteron.deeven.me \
  --brand "Iteron Office" --brand-url https://iteron.deeven.me --ssl false

openssl genrsa -out ./proof_key 4096
chmod 600 ./proof_key
```

```bash
sudo docker run -d --name iteron-editor --restart unless-stopped --shm-size=512m \
  -e extra_params="--o:ssl.enable=false" \
  -v "$PWD/coolwsd.prod.xml:/etc/coolwsd/coolwsd.xml:ro" \
  -v "$PWD/proof_key:/etc/coolwsd/proof_key:ro" \
  -v iteron-cache:/opt/cool/cache "$IMAGE"
```

Persist + back up `proof_key`; one key shared by replicas. Keep macros off.
Document affinity; one replica for MVP.

## WOPI host + Next.js app

```bash
WOPI_TOKEN_SECRET=$(openssl rand -hex 32)
```

```text
# shared
MONGODB_URI
MONGODB_DB=iteron
APP_URL=https://app.iteron.deeven.me
EDITOR_URL=https://edit.iteron.deeven.me
WOPI_TOKEN_SECRET=<generated>
MAX_FILE_SIZE_MB=100

# WOPI server on :3001
PORT=3001
WOPI_REQUIRE_PROOF=true
AUTH_PROVIDER=clerk
CLERK_SECRET_KEY=sk_live_...
CLERK_PUBLISHABLE_KEY=pk_live_...
CLERK_ISSUER=https://<clerk-frontend-api>
CLERK_API_URL=https://api.clerk.com
CLERK_AUTHORIZED_PARTIES=https://app.iteron.deeven.me,https://iteron.deeven.me
CLERK_APP_ID=app_3NEaOJMSkDW7EGV6CjkMNeqr4uq
STORAGE_DRIVER=gridfs

# Next.js app on :3000
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY=pk_live_...
CLERK_SECRET_KEY=sk_live_...
WOPI_HOST_URL=http://127.0.0.1:3001
```

```bash
cd wopi-host && npm ci
PORT=3001 node src/server.mjs &
cd ../app && npm ci
npm run build && npm start
```

Store secrets in Azure Key Vault + VM env/systemd, GitHub repo secrets only for
CI, or another secret manager. **Never commit `.env`, proof keys or tokens.**

## Clerk + Mongo + R2 + email + Stripe production

- Clerk production keys + domain + callbacks + organizations + verified sender.
- Mongo Atlas production cluster + DB user + `iteron` + VM egress IP / Private
  Link + backups. `GRIDFS_BUCKET=documents` for MVP.
- Object storage scale: S3-compatible `S3Storage` implemented; choose S3/R2/COS
  and verify live + concurrency; Azure Blob adapter not implemented.
- Billing when built: Stripe test + production `pk`, `sk`, `whsec`, price ids.
- App + editor + Pages public routes; CSP/security headers; `no-referrer`.
- Backups; secrets rotation; logs without tokens; observability; incident runbook.

## Verify

```bash
curl -fsS https://app.iteron.deeven.me/healthz
curl -fsS https://edit.iteron.deeven.me/hosting/discovery | grep '<proof-key'
curl -fsS https://edit.iteron.deeven.me/hosting/discovery | head
```

Create/sign in; create DOCX/XLSX/PPTX; upload; open + save; reload; check Mongo
+ GridFS versions; share viewer + editor; revoke; rename; export PDF; test two
users on same document; confirm `app.` + `edit.` + `iteron.` domains.
