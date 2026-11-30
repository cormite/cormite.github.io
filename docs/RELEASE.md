# Release process

```
feature/* ──PR──▶ test ──auto──▶ STAGING (browser-testable)
                     │
                     └──PR (you approve)──▶ master ──manual workflow + approval──▶ PRODUCTION
```

| Environment | Branch | URL | Trigger |
|---|---|---|---|
| Staging (private) | `test` | https://cormite-staging.pages.dev (password prompt) | automatic on every push to `test` (Cloudflare Pages Git integration) |
| Production | `master` | https://carlosfernandezsanmillan.com (GitHub Pages; Cloudflare Pages on standby) | **manual only** (`Deploy production` workflow) |

Production is never updated by a push. Two gates apply:
1. Run **Actions → Deploy production → Run workflow** on `master` and type `DEPLOY`.
2. A reviewer must approve the run (GitHub Environment `production` → required reviewers).

## Daily flow
1. Work on `test` (or a branch merged into it). Push.
2. CI runs (reproducible build check + Playwright smoke tests, desktop and mobile).
3. Staging redeploys. Review it in the browser.
4. Happy? Open a PR `test` → `master`, merge it (does **not** publish once Pages source is GitHub Actions).
5. Run **Deploy production**, type `DEPLOY`, approve. Live in about a minute.

## Local
```bash
npm ci
npm run build          # tailwind + static pages (set SOURCE_DATE=<ISO date> for a reproducible build)
npm run serve          # http://localhost:4173
npx playwright install chromium   # one-time
npm test               # Playwright with its own Chromium (same as CI)
```

### Local testing: why not `PW_CHANNEL=chrome`?
`npm run test:local` runs the suite in your installed Google Chrome. On macOS that works, but **Chrome starts
GoogleUpdater, which inherits Playwright's stdout/stderr pipes and keeps running for minutes**, so the runner
sometimes waits long after the last test (root cause verified by inspecting the stuck worker's open sockets).
Use `npm test` with Playwright's own Chromium for normal work; it is hermetic and identical to CI.

### Layout-shift budget
`tests/quality.spec.mjs` measures CLS on a throttled connection. The web fonts have metric-matched Georgia
fallbacks (`assets/css/styles.css`), so the budget is 0.02 where Georgia exists (macOS/iOS/Windows) and the official
"good" limit of 0.1 elsewhere (typically Linux CI). If you change fonts or font sizes, recompute the fallback metrics.

### Contrast
axe cannot judge text over gradients, so `tests/contrast.spec.mjs` measures contrast from rendered pixels for every
visible text element. Small text on dark surfaces uses `--color-accent-on-dark` (`#EFC54F`).

### Regenerating binary assets (outputs are committed)
```bash
npm run build:images                      # responsive AVIF/WebP/JPG from docs/source-assets/new-photo.png
PW_CHANNEL=chrome npm run build:social    # 1200x630 link-preview card
PW_CHANNEL=chrome npm run build:icons     # favicon.ico, PNG icons and site.webmanifest
```

### Dependencies
Dependabot opens weekly PRs against `test`. **Tailwind stays on 3.x on purpose** (4.x changes the CLI, config format and
CSS defaults); Dependabot is configured to skip that major bump. GitHub Actions are pinned to current majors and the CI
runner image is pinned to `ubuntu-24.04` so builds do not change under us.

## One-time setup (cannot be done from code)
**A. Cloudflare Pages (private staging)** - no tokens or secrets are stored in GitHub.
1. Free account at https://dash.cloudflare.com/sign-up.
2. Workers & Pages -> Create -> Pages -> **Connect to Git** -> authorise the Cloudflare GitHub app for **only** `cormite/cormite.github.io` -> select it.
3. Project name `cormite-staging`. **Production branch: `test`**. Framework preset: None.
   Build command: `node scripts/assemble-site.mjs --staging --out _site` Build output directory: `_site`.
   Environment variable: `NODE_VERSION` = `22`. Save and deploy.
4. Password gate (free, no payment details): `functions/_middleware.js` asks for a password on every request and **fails closed** (503) if no password is set. Generate one and copy it to the clipboard without printing it, then store it in your password manager:
   `openssl rand -base64 24 | tr -d '\n' | pbcopy`
   Cloudflare -> Workers & Pages -> `cormite-staging` -> Settings -> Variables and Secrets -> Add -> type **Secret**, name `STAGING_PASSWORD`, paste the value, for **both Production and Preview**. Then Deployments -> Retry (or push). Rotate the password any time by changing the secret.
   Cloudflare Access (SSO/MFA) is the stronger alternative but requires payment details even on the free plan, so it is intentionally not used.

**B. GitHub** (order matters: merging into `master` publishes immediately while Pages still deploys from the branch, so switch Pages to Actions BEFORE the first merge)
1. Settings -> Environments -> New environment `production`: Required reviewers = you; Deployment branches = Selected branches -> `master`.
2. Settings -> Branches -> Add rule for `master`: require a pull request, require status check `verify`, block force-push and deletion.
3. Settings -> Pages -> Source = **GitHub Actions** (keep custom domain `www.cormite.com`, Enforce HTTPS). The already-published site keeps being served; pushes to `master` no longer publish.
4. Open a pull request `test` -> `master` and merge it (publishes nothing).
5. Actions -> **Deploy production** -> Run workflow on `master` -> type `DEPLOY` -> approve the run.

`scripts/assemble-site.mjs` is shared by staging and production: it copies an explicit allowlist of files (never the whole repo), and fails if any file referenced by the pages is missing.

## Production on GitHub Pages (decided 2026-11-28)

**Why.** Spanish providers block shared Cloudflare addresses during LaLiga matches by court order. The public monitor
hayahora.futbol (data from 29 Sep 2026) shows this site's Cloudflare addresses 188.114.96.5 / 188.114.97.5 blocked on
12-13 match days, 74-103 hours per provider. GitHub Pages (185.199.108-111.153, four addresses) had one address blocked
once, for 12 minutes. Production therefore runs on GitHub Pages; Cloudflare keeps the DNS (DNSSEC) and the Cloudflare
Pages project stays deployable as a fallback.

**What changes.** GitHub Pages sends no custom headers: no HSTS header, no frame-ancestors, no Permissions-Policy, 10-minute
caching. The CSP (with `upgrade-insecure-requests`) and the speculation rules are inside every page.
`scripts/verify-live.mjs --target github-pages` checks what this host can be held to; the uptime workflow passes the target.

**Cutover, in this order.** Do it on an evening with no LaLiga match and allow an hour. The live site has sent
`Strict-Transport-Security: max-age=31536000`, so between step 4 and the certificate in step 5 returning visitors get a
certificate error they cannot click past; that window is the real downtime (usually 10-30 minutes). State before the
cutover (checked 2026-11-29): apex and `www` proxied to Cloudflare Pages, no CAA record (Let's Encrypt is allowed),
DNSSEC on, mail through Cloudflare Email Routing (MX route1-3, SPF, DMARC `p=reject`).
1. GitHub account -> Settings -> Pages -> Verified domains -> Add `carlosfernandezsanmillan.com`; put the TXT record it
   shows (`_github-pages-challenge-cormite`) in Cloudflare DNS; Verify. Then repo -> Settings -> Pages: Source = GitHub
   Actions; Custom domain = `carlosfernandezsanmillan.com` (replaces `www.cormite.com`); Save. "DNS check unsuccessful"
   is expected until step 4. *Check:* `dig +short TXT _github-pages-challenge-cormite.carlosfernandezsanmillan.com`
   returns the value; the domain shows Verified.
2. Repo -> Settings -> Secrets and variables -> Actions -> Variables: `PRODUCTION_TARGET` = `github-pages`; delete
   `PRODUCTION_URL` (the URL then comes from `SITE_ORIGIN`). *Check:* only `PRODUCTION_TARGET` is listed.
3. Pull request `test` -> `master`, wait for CI, merge. Actions -> **Deploy production** -> branch `master`, type
   `DEPLOY`, approve. This publishes to GitHub Pages before any visitor is sent there; its verify step still reaches the
   Cloudflare site and may fail, which is expected here. *Check that GitHub already serves the new build* (each line
   should print `200 1`):
   `for ip in 108 109 110 111; do curl -s -H 'Host: carlosfernandezsanmillan.com' http://185.199.$ip.153/ -o /tmp/gh.html -w '%{http_code} '; grep -c inline-speculation-rules /tmp/gh.html; done`
4. Open the DNS page directly,
   `https://dash.cloudflare.com/?to=/:account/carlosfernandezsanmillan.com/dns/records`, and click **Export** (the
   button between Import and Add record; it downloads `carlosfernandezsanmillan.com.txt`, the rollback copy). Then open
   `https://dash.cloudflare.com/?to=/:account/pages/view/cormite-production/domains` (tab **Custom domains**). For the
   apex and for `www`: the `...` button at the end of the row -> **Remove domain** -> **Remove domain**. Cloudflare then
   deletes the matching CNAME record itself. Leave `www.cormite.com` attached, because it's the legacy domain. Back
   on the DNS page, **Add record** nine times, every one with Proxy status switched off (**DNS only**) and TTL Auto: `A @` 185.199.108.153, 185.199.109.153, 185.199.110.153, 185.199.111.153; `AAAA @`
   2606:50c0:8000::153, 2606:50c0:8001::153, 2606:50c0:8002::153, 2606:50c0:8003::153; `CNAME www` ->
   `cormite.github.io`. Leave MX, SPF, DMARC and the TXT records as they are, and leave DNSSEC on. Redirect rules for this
   zone stop applying to grey-cloud records; GitHub redirects `www` to the apex itself, keeping path and query.
   *Check:* `dig +short A carlosfernandezsanmillan.com @abby.ns.cloudflare.com` lists the four 185.199 addresses,
   `dig +short www.carlosfernandezsanmillan.com @abby.ns.cloudflare.com` starts with `cormite.github.io.`, and
   `dig +short MX carlosfernandezsanmillan.com` still lists route1-3.
5. Repo -> Settings -> Pages: wait for "DNS check successful" and the certificate, then tick **Enforce HTTPS**. If no
   certificate after 30 minutes, remove and re-add the custom domain once; after an hour without one, roll back.
   *Check:* `curl -sI https://carlosfernandezsanmillan.com/ | grep -iE '^HTTP|^server'` gives `200` and `GitHub.com`;
   `curl -sI http://carlosfernandezsanmillan.com/` and `curl -sI https://www.carlosfernandezsanmillan.com/es/` give 301
   to `https://carlosfernandezsanmillan.com/` (the second keeping `/es/`).
6. Re-run **Deploy production**; its verify step must pass on the real domain. Run the **Uptime** workflow by hand.
   *Check:* `node scripts/verify-live.mjs https://carlosfernandezsanmillan.com --target github-pages` exits 0, and the
   EN/ES/IT pages, CV download and Trust page open in a private window on a phone and a computer.
The legacy `cormite.com` zone keeps its Cloudflare redirect; only that redirect is exposed to match-time blocks.

**Done 2026-11-30.** Steps 1-6 completed; Let's Encrypt issued the certificate within minutes and Enforce HTTPS is on.

**Rollback (about 5 minutes):** delete the nine GitHub records on the DNS page, then on the `cormite-production`
**Custom domains** tab use **Set up a custom domain** to add the apex and `www` again (Cloudflare recreates proxied records); set `PRODUCTION_TARGET` = `cloudflare`; re-run Deploy production.

## Production on Cloudflare Pages (real security headers) - LIVE 2026-11-05, standby after the GitHub Pages cutover
GitHub Pages cannot send HTTP response headers, so the live site has no HSTS, clickjacking protection, Referrer/Permissions
policy or CSP *header* (the CSP `<meta>` still applies). Cloudflare Pages can, and it also allows one-year immutable caching
for the content-hashed bundles. The same `Deploy production` workflow (DEPLOY + reviewer approval) publishes to either target,
chosen by the repository variable `PRODUCTION_TARGET` (`github-pages` default, or `cloudflare`).

What ships: `scripts/security-headers.mjs` generates `_headers` (`assemble-site.mjs --cloudflare`); after every deploy
`scripts/verify-live.mjs` fails the run if any header, cache rule or exposure check is wrong.

**One-time setup** (needs your Cloudflare and GitHub accounts):
1. Cloudflare: My Profile -> API Tokens -> Create Token -> Custom token. Permission: **Account -> Cloudflare Pages -> Edit** only.
   Name it `github-deploy-production`. Copy the token (shown once). Copy your **Account ID** (Workers & Pages overview).
2. Create the project (your terminal; the token stays in your shell, nothing is written to disk):
   `CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<id> npx wrangler@4.157.0 pages project create cormite-production --production-branch main`
3. GitHub -> Settings -> Environments -> `production` -> add secrets `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
4. GitHub -> Settings -> Secrets and variables -> Actions -> Variables: `PRODUCTION_TARGET` = `cloudflare`,
   `PRODUCTION_URL` = `https://cormite-production.pages.dev` (temporary, until step 6).

**State and lessons from the cutover (2026-11-05):**
- Production is `cormite-production` on Cloudflare Pages, domain `www.cormite.com`; variables `PRODUCTION_TARGET=cloudflare`, `PRODUCTION_URL=https://www.cormite.com`.
- `wrangler pages deploy` bundles `./functions` from its working directory. The workflow therefore deploys from inside `_site`; from the repo root it shipped the staging password gate (503 everywhere). `tests/headers.spec.mjs` guards this.
- Cloudflare's zone-level HSTS setting (SSL/TLS -> Edge Certificates) overrides the origin header. It is set to 12 months, include-subdomains off, preload off (a leftover `max-age=0` disabled HSTS). It also applies to the other proxied subdomains of the zone.
- The apex A/AAAA records still point at GitHub Pages IPs (proxied); they are never reached because the apex redirect rule answers first. Leave them.
- Verify at any time: `node scripts/verify-live.mjs https://www.cormite.com`.

**Cloudflare zone configuration (audited and set 2026-11-05, free plan):**
- DNS (6 records): proxied `AAAA @ 100::` (placeholder so the apex redirect runs), proxied `www` CNAME -> `cormite-production.pages.dev`,
  SPF `v=spf1 -all`, DMARC `v=DMARC1; p=reject; sp=reject; adkim=s; aspf=s`, null MX `0 .`, Google Search Console verification TXT.
  The domain deliberately sends and receives no mail. If mail is ever needed, replace SPF/DMARC/MX first.
- Apex: Redirect Rule "Apex to www" (`http.host eq "cormite.com"` -> `concat("https://www.cormite.com", http.request.uri.path)`, 301, preserve query string).
  No Page Rules remain.
- SSL/TLS: Full (strict), Always Use HTTPS on, minimum TLS 1.2, TLS 1.3 on, HSTS 12 months (no subdomains, no preload), Automatic HTTPS Rewrites on.
- Speed: HTTP/2 and HTTP/3 on, Early Hints on. Deliberately OFF: Rocket Loader, Auto Minify, Cloudflare Fonts, Speed Brain, Real User Monitoring
  and "Enable all available settings" (they inject scripts or rewrite assets and conflict with the strict CSP and consent model). Bot Fight Mode and CAA records were left off on purpose.
- DNSSEC: on. DS (key tag 2371, algorithm 13, digest type 2) is registered at the registrar (DonDominio). If Cloudflare ever re-keys, update the DS there.
- Registrar: DonDominio; domain expires 2027-04-13 (check auto-renew).

**Rehearsal (no visitor impact):** run Deploy production. It publishes to `cormite-production.pages.dev`, verifies headers there, and
the real site is untouched. Open that URL and check it.

**Cutover:**
5. Cloudflare -> DNS -> delete the `www` CNAME (-> `cormite.github.io`).
6. Cloudflare -> Workers & Pages -> `cormite-production` -> Custom domains -> add `www.cormite.com` (Cloudflare creates the record and the certificate).
7. Set the variable `PRODUCTION_URL` = `https://www.cormite.com`, re-run Deploy production, confirm it verifies on the real domain.
8. GitHub -> Settings -> Pages: **keep** the custom domain. DNS no longer points at GitHub, but while it is set `https://cormite.github.io/` answers `301 -> https://www.cormite.com/` (removing it would expose a stale duplicate copy of the site) and the 2-minute rollback stays ready.
The apex redirect rule (`cormite.com` -> `www`) is unchanged.

**Rollback (about 2 minutes):** Cloudflare DNS: point `www` CNAME back to `cormite.github.io` and re-add the GitHub Pages custom domain;
set `PRODUCTION_TARGET` = `github-pages`; re-run Deploy production.

HSTS is sent with `includeSubDomains` on `www.cormite.com` only (it covers `*.www.cormite.com`, nothing else), so your other
subdomains (mail, bastion, ...) are not affected. Preload is deliberately not enabled.

## Rollback
Re-run **Deploy production** after `git revert` on `master`, or run it on an earlier commit via a `hotfix/*` PR into `master`.

## Build architecture (what `npm run build` does)
1. `build:css` – Tailwind scans the page template, build script, pages and JS, and emits `assets/css/tailwind.css`.
2. `build:pages` – bundles + minifies JS/CSS into **hashed files in `assets/dist/`** (esbuild), runs the real renderer (`assets/js/site-render.js`) inside jsdom to pre-render EN/ES/IT pages, converts icons to inline SVG, splits the hero name for the kinetic reveal, injects CSP, preloads and responsive `<picture>` markup, and writes `sitemap.xml`.
3. The browser does **not** re-render: pages carry `data-prerendered="true"`. Source of truth for content is `assets/js/site-content.js`.
4. Output is committed; CI rebuilds and fails if the committed output is stale.

Regenerate binary assets only when needed (outputs are committed):
```bash
npm run build:images                       # responsive AVIF/WebP/JPG from docs/source-assets/new-photo.png
PW_CHANNEL=chrome npm run build:social     # 1200x630 link-preview card -> assets/og/og-card.jpg
```

## Privacy and security notes
- Google Analytics 4 loads **only after the visitor accepts** (Consent Mode v2 defaults to denied; ads signals off). Choice stored in `localStorage` (`cormite-consent-v1`); footer button "Privacy settings" reopens it.
- CSP is delivered via `<meta>` (GitHub Pages cannot set headers). A meta CSP cannot enforce `frame-ancestors`, `X-Frame-Options`, HSTS or `Permissions-Policy`. For those, put Cloudflare (free) in front of the domain and add response headers there.
- Inline `style` attributes are allowed (`style-src-attr`) because the markup uses them for animation delays; scripts are strictly same-origin plus googletagmanager.com.
- Dependabot opens weekly dependency PRs against `test`.

## Accessibility and motion
- `tests/a11y.spec.mjs` runs axe (WCAG 2.1 A/AA + best practice) on all three pages, with the consent banner open and closed, desktop and mobile. Serious/critical violations fail CI.
- All motion (constellation canvas, spotlight, tilt, kinetic name, counters, reveal) is disabled or settled under `prefers-reduced-motion` and data-saver. Without JavaScript everything stays visible.
- axe cannot measure text over gradients; gold-on-dark contrast was verified by calculation and fixed with `--color-accent-on-dark`.

## Primary domain: carlosfernandezsanmillan.com (2026-11-05)

The professional identity moved to **https://carlosfernandezsanmillan.com** (bare apex). The domain is a single setting, `SITE_ORIGIN` in `assets/js/site-content.js`; CNAME, robots.txt, sitemap, canonical/hreflang/Open Graph, JSON-LD and the social card all follow it.

Cloudflare state (zone `carlosfernandezsanmillan.com`, same account):
- Pages project `cormite-production` serves both `carlosfernandezsanmillan.com` and `www.` (custom domains).
- Redirect Rule "www to apex": `www` -> apex, 301, path and query preserved.
- DNSSEC on (DS at DonDominio, digest verified against the published KSK, validated by 1.1.1.1/8.8.8.8/9.9.9.9).
- Email Routing, receive-only: `hello@` (public), `carlos@`, `security@` forward to the owner's private mailbox; catch-all off. SPF `include:_spf.mx.cloudflare.net -all`, DMARC `p=reject; sp=reject; adkim=s; aspf=s`. Verified end to end from an outside account.
- Corporate senders may hold mail to a newly registered domain for a while (observed from one corporate account); not a configuration fault.

Cutover order (the owner runs every step; nothing here is automatic):
1. Merge `test` -> `master` (publishes nothing).
2. Set repository variable `PRODUCTION_URL` = `https://carlosfernandezsanmillan.com` BEFORE deploying, so `verify-live` checks the new host.
3. Run `Deploy production` (DEPLOY + reviewer approval).
4. Only after the new domain is live and verified: on the `cormite.com` zone, change the "Apex to www" Redirect Rule so `cormite.com` and `www.cormite.com` 301 to `https://carlosfernandezsanmillan.com` + path + query, and detach `www.cormite.com` from the Pages project (or keep it; the rule runs first).
5. Search Console: add `carlosfernandezsanmillan.com` as a Domain property, then use Change of Address from the old property.

Rollback: re-point the `cormite.com` redirect back and revert `SITE_ORIGIN` through the normal gated flow; GitHub Pages remains the 2-minute rollback for the site itself.

## Release 2 features (built 2026-11-05)

- **Command menu** (`assets/js/site-palette.js`): Cmd/Ctrl+K, `/` (outside form fields) or the search button in the navigation. A native `<dialog>` (focus trap, Esc and focus restore from the platform), built lazily on first open, EN/ES/IT strings in `site-content.js` (`paletteXxx`). Lists sections, language switch, CV, email, LinkedIn and GitHub; every item also exists as a normal link on the page. One consent-gated analytics event, `palette_open`. The visible shortcut hint is CSS-generated content and the shortcut is part of the button's accessible name (axe `label-content-name-mismatch`).
- **"Now" line**: live Milan time (`Intl`, `Europe/Rome`) after the location in the hero chip. Client-side only; the pre-rendered HTML contains an empty, width-reserved `#hero-time`, which keeps the build reproducible.
- **`/llms.txt`** and **`/.well-known/security.txt`**: generated by `scripts/build-static-pages.mjs` from the same content and committed like the sitemap. Served as `text/plain; charset=utf-8` (rules in `scripts/security-headers.mjs`), checked by `verify-live`. Not published on staging. The GitHub Pages rollback layout adds `.nojekyll` so the dot-folder is served. wrangler 4.157.0 uploads `.well-known` (its Pages ignore list is `_worker.js`, `_redirects`, `_headers`, `_routes.json`, `functions`, `.DS_Store`, `node_modules`, `.git`, `.wrangler`).
- **security.txt renewal**: `Expires` is the build date plus one year, so every release renews it. `tests/discoverability.spec.mjs` fails when fewer than 30 days remain; the fix is to run `npm run build`, commit and release.
- Bundle growth: about 2.3 KB gzip of JavaScript (budget 10 KB).

## Uptime alert (`.github/workflows/uptime.yml`)

Every 30 minutes (minutes 17 and 47) GitHub runs `scripts/uptime-check.mjs` against production. It checks, with one retry after 20 s so a single blip does not alert:
the site and its security headers (`verify-live`), `www` and the legacy `cormite.com` / `www.cormite.com` 301 redirects (path and query kept), the TLS certificate (at least 14 days left), e-mail routing (the three Cloudflare MX records), and `security.txt` (at least 14 days left, so it doubles as the renewal reminder).

- **Alert:** a failed run e-mails the people who watch Actions failures (by default the author of the last change to the workflow file). Check *GitHub > Settings > Notifications > Actions* keeps failed-workflow e-mail on. To run it now: *Actions > Uptime > Run workflow*.
- **Free and card-free:** no external service. Scheduled workflows run from `master`, so it starts after the first merge.
- **Gotcha:** GitHub pauses scheduled workflows in a repository with no activity for 60 days; any push re-enables them (the page is released often enough, and a paused schedule shows a banner on the Actions page).
- The same script is runnable by hand: `node scripts/uptime-check.mjs`.

## Performance budget (`tests/performance.spec.mjs`, part of `npm test` and therefore of CI)

Deterministic limits for the first visit of each language page (consent denied), measured as a CDN sends it (gzip for text, raw for fonts and images). Current: 9 requests, about 152 KB.

| Limit | Value | Today |
|---|---|---|
| Requests | 12 | 9 |
| Total | 200 KB | 152 KB |
| HTML | 18 KB | 13.5 KB |
| JavaScript | 30 KB | 23.5 KB |
| CSS | 11 KB | 7.7 KB |
| Fonts | 110 KB (4 files) | 91 KB (4 files) |
| Images | 25 KB | 15.7 KB |

Also enforced: one stylesheet, no render-blocking script, hero image `fetchpriority=high` and not lazy, content-hashed bundle names, and no request to any other host before analytics consent. Timing metrics (LCP, CLS) are not asserted here because they depend on the machine; CLS has its own test in `tests/quality.spec.mjs`. A limit may be raised only on purpose, in a commit that says why.

## CI speed: parallel test groups (`.github/workflows/ci.yml`, `deploy-production.yml`)

The suite needs about 400 s of single-core work, and a GitHub runner runs two tests at a time, so one job took 3.5-4 minutes. It now runs as parallel jobs:

| Job | What | Notes |
|---|---|---|
| `static` | reproducible build, deploy layouts, dependency audit | no browser, about 20 s |
| `tests (contrast-desktop)`, `tests (contrast-mobile)` | the pixel-measured contrast checks, one project each | the slowest file, split by project |
| `tests (quality)`, `tests (ui)`, `tests (media)` | quality / palette + a11y / portrait, transitions, performance, mobile menu | hand-balanced groups |
| `tests (rest)` | every spec file not named in a group (smoke, headers, domain, ...) | automatic: a new spec file can never be skipped |
| `verify` | passes only when `static` and every test group passed | **keep this job name: the branch-protection rule requires a check called `verify`** |

- Groups live in `GROUPS` in `playwright.config.mjs` (selected by the `TEST_GROUP` environment variable; without it, a local `npm test` runs everything). Groups were balanced by measured time (20-34 s each on a 2-worker run).
- Files that do not depend on the viewport (headers, domain, discoverability, uptime, staging gate, explicit-size tests) run once in the `once` project instead of once per viewport: 262 tests instead of 298 with the same coverage. Tests inside a file run in parallel (`fullyParallel`).
- Shared setup (Node, npm cache, Playwright Chromium cached by version) is the composite action `.github/actions/prepare`. It does **not** call apt in the normal case: the runner image already contains every library Chromium needs, and `playwright install --with-deps` only adds CJK/Thai/X11 font packages (about 21 MB from an Ubuntu mirror) that this site never uses. That download stalled for 8+ minutes in one parallel job of the first run (and a stuck root `apt-get` then blocked the retries on the dpkg lock). The action installs the browser alone, checks that Chromium starts, and installs OS dependencies (with a kill-and-retry loop) only if it does not.
- `tests/ci-config.spec.mjs` guards the wiring: a job named `verify` that needs `static` and `tests`, every matrix group exists in the config, the `rest` group runs, and no spec file is in two groups.
- Adding a slow spec file: it lands in `rest` automatically; if `rest` becomes the slowest job, move the file into a named group in `GROUPS` and add that group to the matrix in both workflows.
- Deploy production runs the same verification on `master` before anything is published; because the groups run side by side that gate is also about twice as fast.

## Release 3: speed you can see, and trust you can read (built 2026-11-06)

- **Speculation rules.** `assets/speculation-rules.json` is announced by a `Speculation-Rules` response header (generated into `_headers`, `scripts/security-headers.mjs`) and served as `application/speculationrules+json`. Chromium prerenders the next same-site page when the pointer rests on a link (`eagerness: moderate`: nothing is fetched unseen); other browsers ignore it. Analytics and the consent banner wait for `prerenderingchange` (`assets/js/consent.js`), so a background prerender is never counted as a visit. Headless Chromium refuses to prerender while DevTools is attached, so `tests/speculation.spec.mjs` proves the part that can be proven: the header carries the right values and the browser accepts the rule set and finds candidate pages.
- **Early Hints.** `scripts/assemble-site.mjs` reads the built home page and writes a `Link: ...; rel=preload` header (stylesheet, script, fonts) for the pages; Cloudflare turns it into a `103` response. The test checks every preloaded file exists in the output. After a deploy, `curl -sI --http2 https://carlosfernandezsanmillan.com/` shows the `link` header; a `103` appears with `curl -v`.
- **"How this page performed"** (`assets/js/site-colophon.js`, footer button and command menu): real values from the Performance API, never estimates, nothing sent. The budget shown matches `tests/performance.spec.mjs`; change both together.
- **Scroll progress** uses a CSS scroll timeline where supported (the script only drives it elsewhere). Command menu open and close use `@starting-style`.
- **Contact card.** `npm run build` writes `carlos-fernandez-san-millan-{en,es,it}.vcf` (vCard 3.0, CRLF) from the same content as the page; linked in the contact section and the command menu.
- **Print stylesheet.** Printing the home page gives a clean document (no navigation, no dark panels, link addresses shown in text). The CV PDFs remain the formal printable document.
- **Trust pages.** `/trust/`, `/es/trust/`, `/it/trust/` are generated by `scripts/build-static-pages.mjs` from `scripts/trust-content.mjs`: no script, same stylesheet, listed in the sitemap and `llms.txt`, linked from every home page footer. Every statement on them describes how the site is built and run; if one of those facts changes (headers, release gates, monitoring, budget), change the text in the same commit. `tests/trust.spec.mjs` guards the links and the claims that name a file or gate.
- **JavaScript budget.** The bundle is now about 27 KB gzip (limit 30 KB) and the stylesheet 9 KB (limit 11 KB); raise a limit only on purpose.

## Release 4: build notes, engineering log and keyboard shortcuts (built 2026-11-06)

- **One shell for document pages.** `renderDocPage()` in `scripts/build-static-pages.mjs` renders trust, build notes and the log: one stylesheet, no script, a language switcher when the page exists in three languages. Texts live in `scripts/trust-content.mjs`, `scripts/stack-content.mjs` and `scripts/changelog-content.mjs` (build-time only, never in the browser bundle). The domain is never written in them (`{security}` and `{host}` tokens), which `tests/domain.spec.mjs` enforces.
- **/stack/, /es/stack/, /it/stack/**: the request path and eight decision records, each with what the choice costs. If a decision changes (hosting, headers, release gates, budget), change the text in the same commit.
- **/changelog/ and /changelog/feed.xml**: English only (an engineering record). **Add an entry at the top of `CHANGELOG` for every release**, with the measured effect and, when it applies, the mistake. The Atom feed derives every date from the entries (never the build clock) so the build stays reproducible; entry ids count from the oldest entry, so adding new ones never changes old ids.
- **Keyboard shortcuts** (`assets/js/site-palette.js`): `?` lists them, `l` next language, `g` then `h a e r s c` jumps to a section. They are ignored in form fields and while a dialog is open. **WCAG 2.1.4** (single-character shortcuts): a checkbox in the `?` dialog switches `/ ? l g` off and the choice is stored in `localStorage` (`cormite-keys`); Cmd/Ctrl+K is unaffected. Do not add another single-character shortcut without routing it through `keysEnabled()`.
- **Command menu** lists the three pages and the shortcut sheet under "This site".
- **JavaScript budget.** The bundle is now about 28.5 KB gzip (limit 30 KB): the next feature that adds script needs something else to go, or a deliberate limit change in `tests/performance.spec.mjs`.
