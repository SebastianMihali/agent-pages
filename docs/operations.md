# Operations

Agent Pages runs as one application instance with one local persistent `/data` volume. SQLite metadata, revision trees, staging state, operation receipts, and credential hashes all live on that volume. Mount no Docker socket or unrelated host secrets.

## Production prerequisites

Prepare:

- an application origin such as `https://app.example.com`;
- a distinct content base domain such as `sites.example.com`;
- DNS and a wildcard certificate for `*.sites.example.com`;
- reverse-proxy routes for the exact application host and one-label content hosts;
- a persistent local filesystem mounted at `/data` and writable by container UID/GID `1000`;
- one strong operator-chosen password, stored only as the supported scrypt hash.

Run exactly one replica. Advisory locking makes a second process on the same local volume fail startup, but replication and network-mounted storage are outside the supported storage model.

## DNS and certificates

Agent Pages does not need a whole domain. It needs the application hostname plus one delegated subdomain for content; the rest of a domain shared with other projects is untouched.

Pick a content zone such as `sites.example.com`. `*.sites.example.com` only ever matches names under that one label; it does not create or affect any other record on `example.com`, including `www.example.com` or another project's subdomain on the same domain.

Exactly two DNS records point at the reverse proxy:

- the application host, `app.example.com`;
- the wildcard content host, `*.sites.example.com`.

The wildcard also covers subdomains that owners choose for their sites, such as `portfolio.sites.example.com`, so choosing or changing a site subdomain needs no DNS or certificate change. The proxy route must therefore accept any single label under the content zone, not only generated site hostnames; see [Reverse proxy](#reverse-proxy).

A wildcard certificate can only be issued through the ACME DNS-01 challenge, because a single HTTP request cannot prove control of every possible subdomain the way it proves control of one host. Traefik's own reference documentation states this plainly: "wildcard certificates can only be generated through a DNS-01 challenge" ([Traefik, ACME certificate resolver reference, "Wildcard Domains"](https://doc.traefik.io/traefik/reference/install-configuration/tls/certificate-resolvers/acme/), v3.7 docs, accessed 2026-09-06). HTTP-01 cannot issue one.

DNS-01 means the proxy itself needs API credentials for your DNS provider, scoped to creating and deleting `TXT` records under `_acme-challenge.<zone>`. Store that credential like any other production secret: it can write DNS records, not just read them.

### Configure and verify the routes

Configure your reverse proxy to terminate HTTPS for the application hostname and the wildcard content hostname, forwarding both to the same application on port `3000`. Preserve any certificate resolvers used by other applications. Keep DNS credentials restricted to the required zone and persist certificate storage across proxy restarts.

For Traefik, use the [ACME certificate resolver reference](https://doc.traefik.io/traefik/reference/install-configuration/tls/certificate-resolvers/acme/) for DNS-01 configuration. Provider credentials and permissions depend on your DNS provider; the [Cloudflare provider reference](https://go-acme.github.io/lego/dns/cloudflare/) documents its token requirements.

Verify `/health/ready` on the application hostname. Then sign in, create a private site with an `index.html` file, and open it through the owner interface to check wildcard routing, TLS and the private-session handoff. Content hostnames serve site files, not application health endpoints. See [Reverse proxy](#reverse-proxy) for forwarding and request-limit requirements.

## Credentials and configuration

Generate the password hash from a checked-out release in an interactive terminal:

```sh
pnpm install --frozen-lockfile
pnpm admin:password-hash
```

Provide the printed value as `ADMIN_PASSWORD_HASH` through the deployment platform's secret configuration. Never place the password or hash in the image, source tree, command history, or a committed environment file.

Required production variables are:

```text
NODE_ENV=production
APP_ORIGIN=https://app.example.com
CONTENT_BASE_DOMAIN=sites.example.com
DATA_DIR=/data
ADMIN_USERNAME=owner
ADMIN_PASSWORD_HASH=<generated scrypt hash>
PORT=3000
```

`.env.example` lists all resource-limit settings and their defaults. Limit values whose names end in `_MB` use binary MiB. Keep `MAX_FILE_SIZE_MB <= MAX_SITE_SIZE_MB <= MAX_TOTAL_SITE_SIZE_MB <= MAX_STORED_SIZE_MB`, and keep `MAX_BATCH_FILES <= MAX_FILES_PER_SITE`. Leave at least `MIN_FREE_DISK_MB` available beyond admitted staging work.

`REVISION_HISTORY_LIMIT` is an integer from 0 through 50, default 5. It retains that many previous revisions per site in addition to the active revision, without an age cutoff. Set 0 for active-only storage behavior. Lowering the limit requires a restart: startup retires excess history before readiness, and cleanup reclaims its files when leases permit. Wait for cleanup or increase storage capacity if the installation is saturated. Raising the limit does not recover revisions already retired. Size capacity for the sum of individually sized retained revisions, rather than multiplying today's smaller active site size by the revision count; allow additional disk room for staging, copies, SQLite and filesystem overhead.

Changing the configured username or password hash requires a restart. Startup preserves the stable owner and API keys while revoking browser sessions, private-site tickets, and grants.

## Statistics

Agent Pages can count visits to public sites itself, without cookies, tracking scripts or third parties. Statistics are turned on per site, from the site detail in the dashboard, the API or MCP; new sites start with them off unless the owner changes the default in **Settings**. They require a [privacy policy](#privacy-policy), and nothing is counted while none is configured. Read the rest of this section before turning them on.

What is counted:

- A **page view** is a GET top-level navigation to an HTML file of a public site that returns 200. Assets, redirects, HEAD requests and navigations that return 404 are not page views; the 404s are counted separately.
- Requests are ignored when their User-Agent is empty or identifies a crawler, link previewer or monitor (`isbot`), when Fetch Metadata shows they are not a document navigation, when they are prefetches or prerenders, and when the browser sends `DNT: 1` or `Sec-GPC: 1`. Visits to private sites, and to sites with statistics off, are never counted.
- A **visitor** is recognized within one site and one UTC day by an HMAC-SHA-256 of the site ID, IP address and User-Agent, keyed by a random salt. The salt and the day's visitor hashes are stored in SQLite so a restart does not double-count, and both are deleted when the UTC day changes, or at the next start if the application was stopped then. A backup taken during the day contains that day's salt and hashes, so protect backups like the live data. Visitors cannot be linked across days or sites.
- Kept per site and day: page views, visitors and 404s, plus page path (without query string), referrer host, country, browser and OS family, device class and primary language. IP addresses, full User-Agent strings, query strings and referrer paths are never stored. Each site, day and dimension keeps at most 100 distinct values.
- Daily aggregates are deleted after 25 months, and with their site when it is reclaimed.

The visitor's address comes from `CLIENT_IP_HEADER`, default `x-forwarded-for`. For `X-Forwarded-For` the application uses the **last** entry, the one appended by the trusted reverse proxy; earlier entries are client-controlled. If a CDN sits in front of the proxy, set the header that carries the real client address after the proxy has validated it, for example `cf-connecting-ip` behind Cloudflare. Without a valid address, visitors are distinguished by User-Agent only and the country is unknown. Never expose port 3000 directly, or a client could choose its own address.

The country comes from the free [DB-IP](https://db-ip.com) Lite country database (CC BY 4.0), which the image downloads during every build and reads from `GEOIP_DATABASE_PATH`. Rebuild the image to refresh it; DB-IP publishes a new edition monthly. Outside Docker, run `pnpm geoip:download` and set `GEOIP_DATABASE_PATH=./.data/geoip/dbip-country-lite.mmdb`. Without the file, countries are unknown and everything else still works. The dashboard credits DB-IP as the license requires.

The design follows the [CNIL conditions for consent-exempt audience measurement](https://www.cnil.fr/fr/cookies-et-autres-traceurs/regles/cookies-solutions-pour-les-outils-de-mesure-daudience), so it is intended to need no cookie banner: one site's audience only, no cookies or device storage, an identifier limited to one site and one day, no cross-site tracking, aggregated results, minimized headers, no campaign parameters and an opt-out. Small counts are not rounded, because only the owner sees them. Other authorities, including the Italian Garante, have not published equivalent guidance for identifiers that are not cookies. While the daily salt exists the hashes are personal data under the GDPR, so visitors must be told about them: that is what the privacy policy is for.

This is not legal advice. Guidance differs between authorities and changes; check the requirements that apply to your sites. A privacy policy is one of the transparency duties; a legitimate-interest assessment and a record of processing may also apply to you.

### Privacy policy

The owner configures one privacy policy for all sites in the dashboard **Settings**. Agent Pages serves it at `/_agent/privacy` on each site's own origin, and tells agents (through MCP instructions, `get_publishing_requirements` and `privacy_link_missing` warnings) to link it from every public site with `<footer><a href="/_agent/privacy">Privacy</a></footer>`. The dashboard flags public sites whose `index.html` lacks the link.

- **Generated**: the owner enters the controller name, address and contact email, and optionally a VAT or tax ID, a data protection officer and additional Markdown, for example about the hosting provider, proxy logs or embedded services. The page explains what visiting a site processes, cookies and visitors' rights, and adds a statistics section on sites that count visits. It is served in Italian to browsers that prefer Italian and in English otherwise, with a link to switch (`?lang=it` or `?lang=en`). Its "last updated" date changes when the policy does.
- **External**: `/_agent/privacy` redirects to an https URL the owner publishes elsewhere. That policy must describe statistics if any site counts visits.

Until a policy is configured, `/_agent/privacy` returns 404 and public sites need no link. Removing the policy stops statistics on every site and breaks existing links, so the dashboard asks for confirmation. Private sites serve the page only to their owner.

## Container build and launch

Build from a clean checkout for the target architecture:

```sh
docker build --pull --tag agent-pages:local .
```

The final image runs as the unprivileged `node` account. For a direct Docker smoke test, place production values in an access-restricted environment file and use a named volume:

```sh
docker volume create agent-pages-data
docker run --detach \
  --name agent-pages \
  --restart unless-stopped \
  --env-file ./.env.production \
  --volume agent-pages-data:/data \
  --publish 127.0.0.1:3000:3000 \
  agent-pages:local
```

For Docker Compose, copy `.env.example` to `.env.production`, set production origins and a generated password hash, then restrict the file and start the checked-in service. Write the hash as an unquoted `ADMIN_PASSWORD_HASH=scrypt$...` value. The service reads this file with Compose's `env_file.format: raw`, so the dollar signs are preserved instead of treated as interpolation; this requires Docker Compose 2.30 or newer ([Compose `env_file` format reference](https://docs.docker.com/reference/compose-file/services/#format)).

```sh
chmod 600 .env.production
docker compose config --quiet
docker compose up --build --detach
docker compose ps
```

The Compose service binds only to loopback, mounts the named `agent-pages-data` volume at `/data`, and allows 130 seconds for shutdown, exceeding the browser upload deadline. Put the reverse proxy in front of it. Stop it without deleting the data volume:

```sh
docker compose down
```

On a container hosting platform, build from the repository's `Dockerfile`, set container port `3000`, mount persistent storage at `/data`, and provide the production environment variables at runtime. Run one replica. Route the exact `APP_ORIGIN` hostname and the wildcard `*.CONTENT_BASE_DOMAIN` hostname, matching any single label as described in [Reverse proxy](#reverse-proxy), to that same application; both routes need HTTPS, while the container itself continues to listen over HTTP on the private network. Confirm `/health/ready` before enabling traffic. Verify wildcard DNS, certificates and routing for each installation; a local image test alone does not establish them.

When the proxy runs in a container network, connect it to port 3000 without publishing that port publicly. The image health check probes readiness using Node, so it does not depend on curl or wget in the runtime image. Configure deployment readiness against `/health/ready` on the internal host; readiness becomes successful only after the installation lock, migrations, storage recovery, and startup cleanup complete.

## Reverse proxy

Route both the exact application host and `*.CONTENT_BASE_DOMAIN` to the same container. Preserve the original external `Host`, replace rather than append trusted forwarded host/protocol fields, and prevent direct public access to port 3000. When any site has [statistics](#statistics) on, the proxy must add the client address to `X-Forwarded-For` (or the header set in `CLIENT_IP_HEADER`). Reject unknown hosts at the proxy as well as in the application.

The content route must match every single DNS label under `CONTENT_BASE_DOMAIN`, not only the 32-character hexadecimal generated site hostnames, because owners can serve a site at a chosen [site subdomain](api.md#site-subdomain). A route limited to generated hostnames lets those sites work while every chosen subdomain fails at the proxy. With Traefik, for example:

```text
HostRegexp(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?[.]sites[.]example[.]com$`)
```

If an existing installation restricts the route to generated hostnames, widen it when upgrading to a release with site subdomains. Names more than one label deep are not site hosts, and the wildcard certificate does not cover them.

Terminate TLS at the proxy and force HTTPS. Disable proxy response caching for application and site responses, and pass the application's security headers through unchanged; replacing `Permissions-Policy` can block camera, microphone or geolocation on sites or expose them on the application. Do not rewrite site paths: uploaded content starts at `/` on its isolated hostname. Preserve request methods and bodies, including JSON bodies on `DELETE`, streamed multipart uploads, and POST requests to the reserved `/_agent/session` handoff. Set the proxy body limit above `MAX_MULTIPART_BODY_MB` so the configured payload plus multipart framing and headers can pass. Allow at least 120 seconds for `/web` multipart requests; `/api` keeps the application's 30-second body deadline.

The application hostname serves login, the owner interface, REST, and MCP. Content hostnames serve only the selected site's files and reserved private-session handoff. Never route uploaded content through the application origin.

## Health and shutdown

Use `/health/live` to determine whether the process is running and `/health/ready` to determine whether it may receive traffic. Health responses contain no paths, credentials, or site metadata.

On shutdown, stop routing new requests and send `SIGTERM`. The runtime stops periodic cleanup, cancels queued or stalled mutation streams, drains owned mutation work, closes SQLite, and releases the installation lock. Allow a termination grace period longer than the proxy's maximum upload/request duration; do not send `SIGKILL` during normal operation.

## Cold backup

The supported MVP backup is a cold copy of the entire data directory. A live file-by-file copy is not consistent across SQLite and revision publication.

For a named Docker volume:

1. Stop the application cleanly and confirm the container has exited.
2. Archive every entry in `/data`, including dotfiles, SQLite sidecars, manifests, staging state, and revision directories.
3. Restrict the archive like a credential secret because it contains private content and API-key hashes.
4. Restart the application after the archive command succeeds.

One example, run from an access-restricted backup directory, is:

```sh
docker stop agent-pages
docker run --rm \
  --volume agent-pages-data:/source:ro \
  --volume "$PWD":/backup \
  alpine:3.22 \
  tar -C /source -czf /backup/agent-pages-data.tgz .
docker start agent-pages
```

Record the application image/version, `APP_ORIGIN`, and `CONTENT_BASE_DOMAIN` with the backup. Do not record plaintext credentials.

## Restore verification

Restore into a fresh, empty volume; never overlay a running or partially populated installation:

```sh
docker volume create agent-pages-restore
docker run --rm \
  --volume agent-pages-restore:/restore \
  --volume "$PWD":/backup:ro \
  alpine:3.22 \
  tar -C /restore -xzf /backup/agent-pages-data.tgz
```

Start one container with the restored volume, the same configured origins, and the intended current owner credentials. Startup reconciliation must finish before readiness succeeds. Then verify all of the following:

1. A browser cookie from before the backup is rejected.
2. The owner can sign in and list the restored private site.
3. Anonymous GET and HEAD requests cannot read that site's HTML or an asset.
4. The owner can open the private site through the application handoff.
5. The active files and visibility match the source installation.
6. An update with the restored current version publishes a new revision at the same site URL.
7. Retained revision history is available to the owner; restoring one changes content at the same URL and preserves visibility and expiration.
8. A retained API key can authenticate unless it was revoked before backup.

Keep the source installation stopped or isolated while testing the restored copy. Two installations must not serve the same site hostnames simultaneously.

Keep a protected backup copy off the application server. Configure a backup schedule and retention policy appropriate to your recovery requirements, and periodically repeat restore verification in isolation.

## Recovery and capacity

Expiration denies reads by time comparison before physical cleanup. Explicit deletion and expiration first commit an inaccessible tombstone, then reclaim files asynchronously with retry. Failed cleanup can therefore continue to consume site-count and stored-byte quota. The stored-byte quota counts retained history and physically pending cleanup, while active-site quota counts active content. The owner overview exposes `historySizeBytes` for retained live historical content; it excludes active content. Staging reservations also count toward admission. Quota bytes represent site payloads, not all disk overhead.

At startup, Agent Pages removes abandoned staging, reconciles retired and orphaned revisions, resumes tombstones, and verifies active revision metadata. A missing or corrupt active revision fails readiness instead of publishing an empty site. Historical revisions are fully verified before restoration. Preserve the volume for diagnosis and restore a known-good cold backup; do not manually point metadata at another revision.

Expected outcomes such as conflicts, denials and limits are not logged. Storage failures and unexpected errors are written to stderr as one JSON line per event (`request_failed`, `tool_failed`, `content_request_failed`, `cleanup_failed`) with the error code, the request ID returned to the client where one exists, and the underlying cause's name, message and system error code. Clients never receive the cause. Use the request ID to correlate a client-reported failure with its log line.

Monitor filesystem free space as well as application quota errors. SQLite, logs, manifests, and filesystem allocation overhead consume space beyond accounted site bytes. New publications are rejected when stored quota or disk space is full; the server does not retire retained history early to make room. Restoration uses existing stored files, reserves only any increase in active-site usage and may therefore succeed when stored quota is full. A restoration that does not increase active usage may succeed after an operator lowers the active-total limit, subject to current per-file, file-count and per-site limits. `QUOTA_EXCEEDED` requires freeing capacity or changing coherent limits; `STORAGE_UNAVAILABLE` and `BUSY` should be retried with the same operation ID after the underlying condition clears.
