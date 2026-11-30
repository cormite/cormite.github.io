// Post-deploy check: the live site must carry its security policy and must not publish internal files.
//   node scripts/verify-live.mjs https://<your-domain> [--target github-pages|cloudflare]
// The target (default: $PRODUCTION_TARGET, else github-pages) decides what the host can be held to:
//   cloudflare   -> real response headers (HSTS, CSP, no framing...) and one-year immutable caching of hashed files;
//   github-pages -> no custom headers are possible, so the Content Security Policy must be in the page itself.
// Exits non-zero (and the deploy workflow fails) if anything is missing; 2 on a usage error.
import { REQUIRED_RESPONSE_HEADERS } from './security-headers.mjs';

const args = process.argv.slice(2);
const targetAt = args.indexOf('--target');
const target = (targetAt >= 0 ? args[targetAt + 1] : process.env.PRODUCTION_TARGET) || 'github-pages';
// The URL is the first argument that is neither a flag nor the value after --target (there is none when it is absent).
const base = (args.find((a, i) => !a.startsWith('--') && (targetAt < 0 || i !== targetAt + 1)) || '').replace(/\/$/, '');
// Plain http only for a stand-in server on this machine (tests); anything public must be https.
if (!/^https:\/\//.test(base) && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(base)) {
  console.error('Usage: node scripts/verify-live.mjs https://<host> [--target github-pages|cloudflare]');
  process.exit(2);
}
if (!['github-pages', 'cloudflare'].includes(target)) {
  console.error(`Unknown target "${target}": use github-pages or cloudflare`);
  process.exit(2);
}

const problems = [];
const check = (ok, message) => { if (!ok) problems.push(message); };
// Every request is bounded: a hung edge must fail the check, not hold the deploy until the job timeout.
const get = (path, init) => fetch(base + path, { redirect: 'manual', signal: AbortSignal.timeout(20000), ...init });

const home = await get('/');
check(home.status === 200, `GET / returned ${home.status}, expected 200`);
const html = await home.text();

function checkPolicy(csp, where) {
  check(csp.includes("default-src 'self'") && csp.includes("object-src 'none'"), `CSP baseline directives missing (${where})`);
  check(!/unsafe-eval/.test(csp) && !/script-src[^;]*unsafe-inline/.test(csp), `CSP must not allow unsafe-eval or inline scripts (${where})`);
}

if (target === 'cloudflare') {
  for (const name of REQUIRED_RESPONSE_HEADERS) check(home.headers.has(name), `missing response header: ${name}`);
  const h = (n) => (home.headers.get(n) || '').toLowerCase();
  check(/max-age=\d{7,}/.test(h('strict-transport-security')), 'HSTS max-age must be at least 1e6 seconds');
  check(h('x-content-type-options') === 'nosniff', 'X-Content-Type-Options must be nosniff');
  check(h('x-frame-options') === 'deny', 'X-Frame-Options must be DENY');
  check(h('cross-origin-opener-policy') === 'same-origin', 'COOP must be same-origin');
  const csp = h('content-security-policy');
  check(csp.includes("frame-ancestors 'none'"), "CSP must include frame-ancestors 'none'");
  checkPolicy(csp, 'header');
} else {
  const meta = (html.match(/<meta[^>]+http-equiv="Content-Security-Policy"[^>]+content="([^"]+)"/i) || [])[1] || '';
  check(Boolean(meta), 'no Content-Security-Policy <meta> in the home page');
  checkPolicy(meta.toLowerCase(), 'meta');
}

// Hashed assets must be cached for a year.
const asset = (html.match(/assets\/dist\/[a-z]+\.[0-9a-f]+\.(?:js|css)/) || [])[0];
check(Boolean(asset), 'no hashed bundle referenced by the home page');
if (asset) {
  const a = await get('/' + asset);
  check(a.status === 200, `${asset} returned ${a.status}`);
  if (target === 'cloudflare') check(/immutable/.test(a.headers.get('cache-control') || ''), `${asset} is not served as immutable`);
}

// Internal files must never be published; missing pages must be a real 404.
for (const p of ['/_headers', '/docs/RELEASE.md', '/package.json', '/functions/_middleware.js', '/tests/smoke.spec.mjs', '/scripts/assemble-site.mjs', '/definitely-not-here/']) {
  const r = await get(p);
  check(r.status === 404, `${p} returned ${r.status}, expected 404`);
}
for (const p of ['/es/', '/it/', '/trust/', '/es/trust/', '/it/trust/', '/stack/', '/es/stack/', '/it/stack/', '/changelog/', '/changelog/feed.xml', '/favicon.ico', '/site.webmanifest', '/sitemap.xml']) {
  const r = await get(p);
  check(r.status === 200, `${p} returned ${r.status}, expected 200`);
}

// Machine-readable files: published, plain text, and security.txt still valid (RFC 9116: Contact + a future Expires).
for (const p of ['/llms.txt', '/.well-known/security.txt']) {
  const r = await get(p);
  check(r.status === 200, `${p} returned ${r.status}, expected 200`);
  check(/^text\/plain/i.test(r.headers.get('content-type') || ''), `${p} content-type is "${r.headers.get('content-type')}", expected text/plain`);
}
{
  const r = await get('/.well-known/security.txt');
  if (r.status === 200) {
    const text = await r.text();
    check(/^Contact: mailto:security@/m.test(text), 'security.txt has no Contact: mailto:security@...');
    const expires = (text.match(/^Expires: (.+)$/m) || [])[1];
    check(Boolean(expires) && new Date(expires) > new Date(), `security.txt Expires is missing or in the past (${expires})`);
  }
}

if (problems.length) {
  console.error(`LIVE VERIFICATION FAILED for ${base}:\n - ` + problems.join('\n - '));
  process.exit(1);
}
console.log(`LIVE VERIFICATION PASSED for ${base} as ${target} (security policy, exposure and page checks)`);
