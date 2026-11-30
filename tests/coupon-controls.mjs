import { chromium, expect } from '@playwright/test';
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await page.goto(process.env.NEXUS_TEST_URL || 'http://127.0.0.1:4310');
  await expect(page.locator('.product-card')).toHaveCount(10);
  await page.getByRole('button', { name: 'Agregar Drift One · Demo al carrito', exact: true }).click();
  await page.getByRole('button', { name: 'Abrir carrito, 1 producto', exact: true }).click();
  await expect(page.getByLabel('Código de descuento', { exact: true })).toBeVisible();
  await page.getByLabel('Código de descuento', { exact: true }).fill('<bad>');
  await page.getByRole('button', { name: 'Aplicar código', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('código');
  await expect(page.getByRole('button', { name: 'Continuar con pedido de prueba', exact: false })).toBeDisabled();
  await page.getByLabel('Código de descuento', { exact: true }).fill('');
  await expect(page.getByRole('button', { name: 'Continuar con pedido de prueba', exact: false })).toBeEnabled();
  console.log('Mobile coupon controls: visible, invalid code explained, unapplied code cannot silently proceed.');
} finally { await browser.close(); }
