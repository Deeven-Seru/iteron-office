# Production coolwsd configuration

`coolwsd` reads one XML file, `/etc/coolwsd/coolwsd.xml`, plus a proof key at
`/etc/coolwsd/proof_key`. The defaults are tuned for a trusted LAN and the
"first WOPI host to connect wins" model — **not** for a public multi-tenant SaaS.

## 1. Generate a hardened config

Start the image once, copy the installed config out, then patch it:

```bash
docker create --name office-tmp "$IMAGE"
docker cp office-tmp:/etc/coolwsd/coolwsd.xml ./coolwsd/coolwsd.orig.xml
docker rm office-tmp

python3 scripts/configure-coolwsd.py \
  --input  infra/coolwsd/coolwsd.orig.xml \
  --output infra/coolwsd/coolwsd.prod.xml \
  --server-name https://edit.iteron.deeven.me \
  --wopi-host   https://app.iteron.deeven.me \
  --brand       "Iteron Office" \
  --brand-url   https://iteron.deeven.me \
  --ssl true
```

The script sets:

| Setting | Value | Why |
|---|---|---|
| `server_name` | our public editor origin | correct absolute URLs behind a proxy |
| `user_interface/brandProductName` | our name | document title / about |
| `user_interface/brandProductURL` | our site | about link |
| `ssl.enable` | `true` (or `false` behind a TLS proxy) | transport |
| `security/enable_macros_execution` | `false` | docs cannot run macros |
| `security/enable_metrics_unauthenticated` | `false` | no public metrics |
| `admin_console/enable` | `false` | no public admin surface |
| `storage/wopi/alias_groups` | `mode="groups"` + our host only | reject rogue WOPI callers |

Review the diff. ElementTree preserves comments, but check ordering and that no
unexpected element was touched.

Mount it read-only in production:

```yaml
volumes:
  - ./coolwsd.prod.xml:/etc/coolwsd/coolwsd.xml:ro
  - ./proof_key:/etc/coolwsd/proof_key:ro
```

## 2. Proof key

One RSA-4096 key, shared by **all** replicas, persisted in a secret:

```bash
docker run --rm "$IMAGE" coolconfig generate-proof-key
```

Or generate locally:

```bash
openssl genrsa -out proof_key 4096
openssl rsa -in proof_key -pubout -out proof_key.pub
```

Requirements:

- Same key on every replica, stable across restarts and deploys.
- Mode `0400`, owned by the coolwsd user.
- Never rotate without an overlap window: coolwsd publishes
  `modulus`/`exponent` **and** `oldmodulus`/`oldexponent`, but this branch
  duplicates the current key into the old slot, so rotation is not graceful yet.
  Treat rotation as a maintenance event and restart all replicas together.
- Verify it appears in `/hosting/discovery` as `<proof-key .../>`. If absent,
  every WOPI request is unsigned and our host must reject it.

## 3. Network and proxy

- Terminate TLS at the edge (Caddy/Nginx/ALB); set `ssl.enable=false` inside the
  private network and `server_name` to the public `https://` origin.
- `proxy_read_timeout` / WebSocket idle timeout must be **> 60 s**; collabora
  keeps a WebSocket open while the document is open. Set 3600 s.
- Do not buffer WebSocket upgrades.
- Restrict `proxy_set_header Host` to the public host so proof-key URIs match.
- Keep `client_max_body_size` above the tenant file-size limit.
- Sticky routing by `WOPISrc` (see `PLAN.md` §3). Two users on the same document
  must reach the same coolwsd replica; collaboration state is in memory.

## 4. Runtime flags

- `--o:sys_template_path=/opt/cool/systemplate`
- `--o:child_root_path=/opt/cool/child-roots`
- `--o:file_server_root_path=/usr/share/coolwsd`
- `--o:cache_files.path=/opt/cool/cache`
- `--o:stop_on_config_change=true`
- `--o:security.seccomp=true` (default) and the seccomp profile from
  `docker/cool-seccomp-profile.json`.

## 5. Monitoring

- `/cool/getMetrics` (authenticated) or the admin console WebSocket for
  Prometheus-style metrics.
- Scrape per-replica; aggregate documents, connections, memory, kit count.
- Alert on: discovery failures, WOPI 401/409 spikes, save failures, kit OOM,
  proof-key missing.

## 6. Things to turn off or gate

| Feature | Default | Recommendation |
|---|---|---|
| Macros | off | keep off; opt-in per enterprise tenant only |
| Admin console | on | off publicly; reach it through an internal-only listener |
| Unauthenticated metrics | off | keep off |
| Remote links / external data | on | restrict with `net.lok_allow` |
| Python compute (`=PY()`) | off | keep off unless the tenant buys it |
| AI providers | off unless configured | per-tenant keys, never a shared key in `coolwsd.xml` |
| Welcome/onboarding tour | on | replace or disable via `welcome` |

## 7. Upgrade procedure

1. Build the new image from a pinned source ref.
2. Run it against a staging WOPI host; open each doc type; save and reload.
3. Compare `/hosting/discovery` and `coolwsd.xml` diffs.
4. Roll one replica at a time; documents on a drained replica are saved and
   unloaded, then reloaded on another replica.
5. Keep the previous image tag for rollback.
