import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawnSync, spawn } from 'node:child_process';
import { test, expect } from 'playwright/test';

// The post-deploy check must judge each host by what that host can do. GitHub Pages cannot send response headers, so
// there the policy has to be in the page itself; Cloudflare Pages must send the real headers.
// A stand-in for GitHub Pages: static files from the assembled site, no custom headers, text/plain for .txt, 404 otherwise.
function githubPagesLike(dir, rewriteHtml = (html) => html) {
  const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.txt': 'text/plain', '.xml': 'application/xml', '.json': 'application/json', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
  return http.createServer((req, res) => {
    let file = path.join(dir, decodeURIComponent(new URL(req.url, 'http://x').pathname));
    if (file.endsWith(path.sep)) file = path.join(file, 'index.html');
    if (!file.startsWith(dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'max-age=600' });
    res.end(file.endsWith('.html') ? rewriteHtml(fs.readFileSync(file, 'utf8')) : fs.readFileSync(file));
  });
}

// target null = no --target flag, so the host comes from PRODUCTION_TARGET, as the Uptime workflow calls it.
const runVerify = (url, target, env = {}) => new Promise((resolve) => {
  const args = target ? ['scripts/verify-live.mjs', url, '--target', target] : ['scripts/verify-live.mjs', url];
  const child = spawn(process.execPath, args, { encoding: 'utf8', env: { ...process.env, ...env } });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  child.on('close', (code) => resolve({ code, out }));
});

test('verify-live passes a GitHub Pages deployment on what it can check, and fails it as a Cloudflare one', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-live-'));
  const out = path.join(parent, 'site');
  try {
    const assemble = spawnSync(process.execPath, ['scripts/assemble-site.mjs', '--out', out], { encoding: 'utf8' });
    expect(assemble.status, assemble.stderr).toBe(0);
    const server = githubPagesLike(out);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    try {
      const asGithub = await runVerify(url, 'github-pages');
      expect(asGithub.code, asGithub.out).toBe(0);
      const asCloudflare = await runVerify(url, 'cloudflare');
      expect(asCloudflare.code).toBe(1);
      expect(asCloudflare.out).toMatch(/missing response header/);
      // Without --target the URL is still the first argument and the host comes from the environment.
      const fromEnv = await runVerify(url, null, { PRODUCTION_TARGET: 'github-pages' });
      expect(fromEnv.code, fromEnv.out).toBe(0);
      const fromEnvCloudflare = await runVerify(url, null, { PRODUCTION_TARGET: 'cloudflare' });
      expect(fromEnvCloudflare.out).toMatch(/missing response header/);
    } finally {
      server.close();
    }
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

test('verify-live refuses plain http except on this machine', async () => {
  const run = spawnSync(process.execPath, ['scripts/verify-live.mjs', 'http://example.org', '--target', 'github-pages'], { encoding: 'utf8' });
  expect(run.status).toBe(2);
});

// A weakened in-page policy must fail the GitHub Pages check: each baseline rule on its own, and each forbidden source.
const WEAKENED = {
  'without object-src none': (html) => html.replace("object-src 'none'; ", ''),
  'without default-src self': (html) => html.replace("default-src 'self'; ", ''),
  'allowing unsafe-eval': (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-eval'"),
  'allowing inline scripts': (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
};
for (const [name, weaken] of Object.entries(WEAKENED)) {
  test(`verify-live fails a GitHub Pages site whose page policy is ${name}`, async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-live-'));
    const out = path.join(parent, 'site');
    try {
      expect(spawnSync(process.execPath, ['scripts/assemble-site.mjs', '--out', out], { encoding: 'utf8' }).status).toBe(0);
      const server = githubPagesLike(out, weaken);
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      try {
        const run = await runVerify(`http://127.0.0.1:${server.address().port}`, 'github-pages');
        expect(run.code, run.out).toBe(1);
        expect(run.out).toMatch(/CSP/);
      } finally { server.close(); }
    } finally { fs.rmSync(parent, { recursive: true, force: true }); }
  });
}

// actions/upload-pages-artifact leaves out every file or folder whose name starts with a dot unless told otherwise, and
// the site publishes /.well-known/security.txt. On 2026-11-29 the first GitHub Pages deploy served it as 404.
test('the GitHub Pages upload keeps the dot-folders the assembled site contains', () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-upload-'));
  try {
    const out = path.join(parent, 'site');
    expect(spawnSync(process.execPath, ['scripts/assemble-site.mjs', '--out', out], { encoding: 'utf8' }).status).toBe(0);
    expect(fs.readdirSync(out).filter((n) => n.startsWith('.'))).toContain('.well-known');
    const workflow = fs.readFileSync('.github/workflows/deploy-production.yml', 'utf8');
    const upload = workflow.match(/uses: actions\/upload-pages-artifact@[^\n]*\n(?:[ \t]+(?:#.*|with:|[\w-]+:.*)\n)*/)[0];
    expect(upload).toMatch(/include-hidden-files:\s*'?true'?/);
  } finally { fs.rmSync(parent, { recursive: true, force: true }); }
});
