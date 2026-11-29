import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test, expect } from 'playwright/test';
import { copyProject } from './helpers/project-copy.mjs';

// What a visitor sees must match what the content says, in every language, and never change after load.
const PAGES = [
  { path: '/', lang: 'en' },
  { path: '/es/', lang: 'es' },
  { path: '/it/', lang: 'it' }
];
const declineConsent = (page) => page.addInitScript(() => localStorage.setItem('cormite-consent-v1', 'denied'));

for (const { path: pagePath } of PAGES) {
  test(`the Contact link stands out as the call to action on ${pagePath}`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await declineConsent(page);
    await page.goto(pagePath);
    const looks = (selector) => page.locator(selector).evaluate((a) => getComputedStyle(a).backgroundColor);
    const contact = await looks('#nav-links-desktop a[href$="#contact"]');
    const home = await looks('#nav-links-desktop a[href$="#home"]');
    expect(contact).not.toBe(home);
    expect(contact).not.toBe('rgba(0, 0, 0, 0)');
  });
}

test('experience timeline: titles face the centre line on desktop', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await declineConsent(page);
  await page.goto('/');
  const panes = await page.evaluate(() => [...document.querySelectorAll('#experience-timeline h3')].slice(0, 4).map((h3) => {
    const pane = h3.parentElement;
    const style = getComputedStyle(pane);
    return { align: style.textAlign, left: style.paddingLeft, right: style.paddingRight, nested: getComputedStyle(pane.parentElement).paddingRight };
  }));
  expect(panes.length).toBe(4);
  // First item sits left of the line (text right-aligned towards it), the second right of it (left-aligned), and so on.
  // 'start' is the computed value of an unset text-align, which is left in a left-to-right page.
  expect(panes.map((p) => (p.align === 'start' ? 'left' : p.align))).toEqual(['right', 'left', 'right', 'left']);
  for (const pane of panes) expect(pane.nested, 'no doubled padding from a wrapper').toBe('0px');
});

test('closed mobile menu cannot be reached with the Tab key', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await declineConsent(page);
  await page.goto('/es/');
  const insideDrawer = [];
  for (let i = 0; i < 25; i += 1) {
    await page.keyboard.press('Tab');
    insideDrawer.push(await page.evaluate(() => Boolean(document.activeElement?.closest('#mobile-menu'))));
  }
  expect(insideDrawer.filter(Boolean)).toEqual([]);
});

test('a ?lang parameter cannot mix languages on a pre-rendered page', async ({ page }) => {
  await page.goto('/?lang=it');
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  const banner = await page.locator('#consent-banner').textContent();
  const englishBanner = await (async () => {
    const other = await page.context().newPage();
    await other.goto('/');
    const text = await other.locator('#consent-banner').textContent();
    await other.close();
    return text;
  })();
  expect(banner).toBe(englishBanner);
  await expect(page.locator('a[href$=".vcf"]').first()).toHaveAttribute('href', /-en\.vcf$/);
});

test('a failure while enhancing the page leaves the pre-rendered language intact', async ({ page }) => {
  await declineConsent(page);
  await page.addInitScript(() => {
    Object.defineProperty(window, '__SITE_PALETTE', { configurable: true, get: () => ({ init() { throw new Error('injected'); } }), set() {} });
  });
  await page.goto('/es/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', /\/es\/$/);
  await expect(page.locator('#hero-download-button')).toHaveAttribute('href', /-es\.pdf$/);
});

test('JSON-LD dateModified is the pinned build date on every page', () => {
  const copy = copyProject();
  try {
    const date = '2026-10-15T08:00:00.000Z';
    const run = spawnSync(process.execPath, ['scripts/build-static-pages.mjs'], { cwd: copy.dir, encoding: 'utf8', env: { ...process.env, SOURCE_DATE: date } });
    expect(run.status, run.stderr).toBe(0);
    for (const file of ['index.html', 'es/index.html', 'it/index.html']) {
      const html = fs.readFileSync(path.join(copy.dir, file), 'utf8');
      const dates = [...html.matchAll(/"dateModified":"([^"]+)"/g)].map((m) => m[1]);
      expect(dates.length, file).toBeGreaterThan(0);
      for (const found of dates) expect(found, file).toBe(date);
    }
  } finally {
    fs.rmSync(copy.parent, { recursive: true, force: true });
  }
});

test('the About portrait is described in the page language', async ({ page }) => {
  const alts = {};
  for (const { path: pagePath, lang } of PAGES) {
    await page.goto(pagePath);
    alts[lang] = await page.locator('#about picture img').getAttribute('alt');
  }
  expect(new Set(Object.values(alts)).size, JSON.stringify(alts)).toBe(3);
  for (const alt of Object.values(alts)) expect(alt).toContain('Carlos Fernández San Millán');
});

test('the contact form drafts its email in the page language', async ({ page }) => {
  const drafts = {};
  for (const { path: pagePath, lang } of PAGES) {
    await page.goto(pagePath);
    drafts[lang] = await page.evaluate(() => {
      const href = window.__SITE_INTERACTIONS.contactMailto({ name: 'Ada', email: 'ada@example.org', message: 'Hello' });
      const url = new URL(href);
      return { to: url.pathname, subject: url.searchParams.get('subject'), body: url.searchParams.get('body') };
    });
  }
  expect(drafts.en.subject).toBe('Website contact from Ada');
  expect(drafts.es.subject).toBe('Contacto web de Ada');
  expect(drafts.it.subject).toBe('Contatto web da Ada');
  expect(drafts.it.body).toBe('Nome: Ada\nEmail: ada@example.org\n\nMessaggio:\nHello');
  for (const draft of Object.values(drafts)) expect(draft.to).toContain('@');
});

test('a second send keeps its confirmation for the full five seconds', async ({ page }) => {
  await page.clock.install();
  await declineConsent(page);
  await page.goto('/');
  const send = async () => {
    await page.fill('#contact-name', 'Ada');
    await page.fill('#contact-email', 'ada@example.org');
    await page.fill('#contact-message', 'Hello');
    await page.locator('#contact-form-submit-button').click();
  };
  const status = page.locator('#form-success');
  await send();
  await page.clock.runFor(4000);
  await send();
  await page.clock.runFor(2000); // the first send's timer would fire here
  await expect(status).not.toHaveClass(/hidden/);
  await page.clock.runFor(3500);
  await expect(status).toHaveClass(/hidden/);
});

for (const size of [{ width: 390, height: 844 }, { width: 360, height: 640 }]) {
  test(`before consent, the banner leaves the hero buttons visible at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    for (const { path: pagePath } of PAGES) {
      await page.goto(pagePath);
      const banner = await page.locator('#consent-banner').boundingBox();
      expect(banner, 'banner shown before a choice').not.toBeNull();
      for (const id of ['#hero-contact-button', '#hero-download-button']) {
        const box = await page.locator(id).boundingBox();
        if (box.y >= size.height) continue; // below the fold anyway: the banner hides nothing the visitor could see
        expect(box.y + box.height, `${pagePath} ${id} ends above the banner`).toBeLessThanOrEqual(banner.y);
      }
    }
  });
}

// One title, said the same way everywhere a page states it: Head of ICT and Acting CIO, in the page language.
const TITLES = {
  en: { head: 'Head of ICT', acting: 'Acting CIO', full: 'Head of ICT & Acting CIO', wrong: /Head of IT\b/ },
  es: { head: 'Responsable de TIC', acting: 'CIO en funciones', full: 'Responsable de TIC y CIO en funciones', wrong: /Responsable de TI\b|CIO interino/ },
  it: { head: 'Responsabile ICT', acting: 'CIO ad interim', full: 'Responsabile ICT e CIO ad interim', wrong: /Responsabile IT\b|CIO a\.i\./ }
};
for (const { path: pagePath, lang } of PAGES) {
  test(`the title is "${TITLES[lang].full}" everywhere on ${pagePath}`, async ({ page }) => {
    const t = TITLES[lang];
    await page.goto(pagePath);
    const facts = await page.evaluate(() => {
      const meta = (sel) => document.querySelector(sel)?.getAttribute('content') || '';
      const ld = JSON.parse(document.getElementById('structured-data').textContent);
      return {
        title: document.title,
        description: meta('meta[name="description"]'),
        og: meta('meta[property="og:description"]'),
        hero: document.getElementById('hero-title').textContent,
        badges: document.getElementById('hero-badge-list').textContent,
        jobTitle: ld.find((x) => x['@type'] === 'Person').jobTitle,
        body: document.body.innerText
      };
    });
    for (const key of ['title', 'description', 'og', 'hero', 'jobTitle']) expect(facts[key], key).toContain(t.full);
    expect(facts.badges).toContain(t.head);
    expect(facts.badges).toContain(t.acting);
    for (const key of Object.keys(facts)) expect(facts[key], key).not.toMatch(t.wrong);
  });
}

// The achievement figures were all reached in the current role since January 2023; the page must say so.
const SCOPE = {
  en: { since: /since January 2023/, analysis: /contract analysis and process optimi[sz]ation/, remote: /remotely/, relocate: /relocating/ },
  es: { since: /desde enero de 2023/, analysis: /análisis de contratos y la optimización de procesos/, remote: /en remoto/, relocate: /traslado/ },
  it: { since: /da gennaio 2023/, analysis: /analisi dei contratti e ottimizzazione dei processi/, remote: /da remoto/, relocate: /trasferimento/ }
};
const MONTHS = { jan: 0, ene: 0, gen: 0, feb: 1, mar: 2, apr: 3, abr: 3, may: 4, mag: 4, jun: 5, giu: 5, jul: 6, lug: 6, aug: 7, ago: 7, sep: 8, set: 8, oct: 9, ott: 9, nov: 10, dec: 11, dic: 11 };
for (const { path: pagePath, lang } of PAGES) {
  test(`figures, dates and availability read correctly on ${pagePath}`, async ({ page }) => {
    const s = SCOPE[lang];
    await page.goto(pagePath);
    const subtitle = await page.locator('#achievements p').first().textContent();
    expect(subtitle).toMatch(s.since);
    expect(subtitle).toContain(TITLES[lang].head);
    expect(await page.locator('#achievements-grid').textContent()).toMatch(s.analysis);
    const footer = await page.locator('#footer-opportunity').textContent();
    expect(footer).toMatch(s.remote);
    expect(footer).toMatch(s.relocate);

    // No two roles share a month: each one starts after the previous one ended.
    const periods = await page.locator('#experience-timeline li p.text-sm').allTextContents();
    const month = (text) => { const [m, y] = text.trim().split(/\s+/); return Number(y) * 12 + MONTHS[m.slice(0, 3).toLowerCase()]; };
    const spans = periods.map((p) => p.split('|')[0].split(/\s[-–]\s/)).map(([from, to]) => ({ from: month(from), to: /\d{4}/.test(to) ? month(to) : Infinity }));
    for (let i = 1; i < spans.length; i += 1) expect(spans[i].to, periods[i]).toBeLessThan(spans[i - 1].from);
  });
}

// Impact cards lead with their figures. A figure shown big must be one the card's own sentence states, so the headline
// can never claim more than the text; every card says where and since when.
for (const { path: pagePath } of PAGES) {
  test(`impact cards lead with figures their text states, with the scope, on ${pagePath}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' }); // final values at once
    await page.goto(pagePath);
    const cards = await page.locator('#achievements-grid > li').evaluateAll((items) => items.map((li) => ({
      values: [...li.querySelectorAll('.impact-value')].map((v) => v.textContent.trim()),
      labels: [...li.querySelectorAll('.impact-label')].map((v) => v.textContent.trim()),
      text: li.querySelector('p:not(.impact-label):not(.impact-scope)')?.textContent || '',
      scope: li.querySelector('.impact-scope')?.textContent || ''
    })));
    expect(cards.length).toBe(4);
    for (const card of cards) {
      expect(card.values.length, JSON.stringify(card)).toBeGreaterThan(0);
      expect(card.labels.length).toBe(card.values.length);
      for (const value of card.values) expect(card.text.replace(/\s/g, ''), value).toContain(value.replace(/\s/g, ''));
      expect(card.scope).toContain('Human Technopole');
      expect(card.scope).toContain('2023');
    }
  });
}

test('impact figures count up when scrolled into view and settle on the exact figure', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('cormite-consent-v1', 'denied'));
  await page.goto('/');
  const first = page.locator('#achievements-grid .impact-value').first();
  const final = await page.evaluate(() => document.querySelector('#achievements-grid .impact-value').getAttribute('data-count'));
  expect(final).toBeTruthy();
  await first.scrollIntoViewIfNeeded();
  await expect(first).toHaveText(final, { timeout: 5000 });
});
