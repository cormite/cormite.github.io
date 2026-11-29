import { test, expect } from 'playwright/test';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Instant navigation: Cloudflare sends a Speculation-Rules header on the three pages and Chromium prerenders the next page
// on hover. Other browsers ignore it. Early Hints: the same pages send a Link header for the critical files.
test.use({ viewport: { width: 1440, height: 900 } });

const assemble = () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'spec-'));
  execFileSync('node', ['scripts/assemble-site.mjs', '--cloudflare', '--out', out], { stdio: 'pipe' });
  return out;
};
const parse = (text) => {
  const rules = {}; let current = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    if (!line.startsWith(' ')) { current = line.trim(); rules[current] = {}; continue; }
    const i = line.indexOf(':'); rules[current][line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return rules;
};

test('production headers: Early Hints on every home page; speculation rules are in the pages, not a header or a file', () => {
  const out = assemble();
  try {
    const rules = parse(fs.readFileSync(path.join(out, '_headers'), 'utf8'));
    for (const page of ['/', '/es/', '/it/']) {
      expect(rules[page]['Speculation-Rules'], page).toBeUndefined();
      const link = rules[page].Link;
      expect(link, page).toMatch(/rel=preload; as=style/);
      expect(link, page).toMatch(/rel=preload; as=script/);
      expect(link, page).toMatch(/as=font; type=font\/woff2; crossorigin/);
      // Every preloaded file exists in the published output (a stale hash would be a 404 on every visit).
      for (const href of [...link.matchAll(/<([^>]+)>/g)].map((m) => m[1])) expect(fs.existsSync(path.join(out, href)), href).toBe(true);
    }
    expect(fs.existsSync(path.join(out, 'assets/speculation-rules.json'))).toBe(false);
    for (const page of ['index.html', 'es/index.html', 'trust/index.html', 'changelog/index.html']) {
      const html = fs.readFileSync(path.join(out, page), 'utf8');
      const inline = (html.match(/<script type="speculationrules">([^<]+)<\/script>/) || [])[1];
      expect(inline, page).toBeTruthy();
      const spec = JSON.parse(inline);
      expect(spec.prerender[0].eagerness, page).toBe('moderate'); // on hover, not on page load: nothing is fetched unseen
      expect(JSON.stringify(spec), page).toContain('/assets/*'); // never prerender files
    }
  } finally { fs.rmSync(out, { recursive: true, force: true }); }
});

// GitHub Pages cannot send headers, so the rules travel inside each page; the CSP allows exactly that and nothing more.
for (const pagePath of ['/', '/es/', '/trust/', '/changelog/']) {
  test(`without any header, Chromium finds the in-page rules and prerender candidates on ${pagePath}`, async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'speculation rules are Chromium-only');
    const violations = [];
    page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) violations.push(m.text()); });
    const cdp = await page.context().newCDPSession(page);
    const ruleSets = []; const sources = [];
    cdp.on('Preload.ruleSetUpdated', (e) => ruleSets.push(e.ruleSet));
    cdp.on('Preload.preloadingAttemptSourcesUpdated', (e) => sources.push(...e.preloadingAttemptSources));
    await cdp.send('Preload.enable');
    await page.goto(pagePath);
    await expect.poll(() => ruleSets.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(ruleSets.every((r) => !r.errorType), JSON.stringify(ruleSets.map((r) => r.errorMessage))).toBe(true);
    await expect.poll(() => sources.length, { timeout: 10_000 }).toBeGreaterThan(0);
    expect(violations).toEqual([]);
  });
}
