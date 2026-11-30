import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

// Bounded smoke check: this process owns and always closes its temporary server.
const server = await createServer({ server: { host: '127.0.0.1', port: 5191, strictPort: true } });
let browser;
const out = path.join(process.env.USERPROFILE || 'C:/Users/pc', 'AppData/Local/hermes/cache/scratch/nexus-frontend-check');
try {
  await mkdir(out, { recursive: true });
  await server.listen();
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1080 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:5191/', { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: /Tu próximo/ }).waitFor();
  await page.waitForFunction(() => !document.querySelector('.skeleton-grid'), { timeout: 20000 });
  const hasCatalog = await page.locator('.product-card').count();
  if (!hasCatalog) await page.getByRole('heading', { name: 'No pudimos cargar el catálogo.' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'desktop horizontal overflow');
  await page.screenshot({ path: path.join(out, 'desktop.png'), fullPage: true });
  await page.getByRole('button', { name: /Abrir carrito/ }).click();
  await page.getByRole('dialog').waitFor();
  await page.waitForTimeout(80);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'panel-title', 'dialog heading receives focus');
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('dialog[open]').count(), 0, 'ESC closes dialog');
  assert.match(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), /Abrir carrito/, 'focus returns to trigger');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: path.join(out, 'mobile.png'), fullPage: true });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, 'mobile horizontal overflow');
  await page.getByRole('button', { name: /Abrir carrito/ }).click();
  await page.screenshot({ path: path.join(out, 'mobile-cart.png') });
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement.closest('dialog') !== null), true, 'keyboard focus remains in dialog');
  assert.deepEqual(errors, [], 'no browser runtime errors');
  console.log(JSON.stringify({ ok: true, realApiProductCount: hasCatalog, checked: ['desktop layout', '390px layout', 'error or real catalog state', 'cart dialog', 'ESC', 'focus restoration', 'focus trap', 'no runtime errors'], screenshots: out }, null, 2));
} finally { await browser?.close(); await server.close(); }
