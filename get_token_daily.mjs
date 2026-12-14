import { chromium } from 'playwright';

const browser = await chromium.launch({ headless: true, executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage();

try {
  await page.goto('https://lh.shift4.com/sign-in', { waitUntil: 'load', timeout: 60000 });

  const emailInput = page.locator('input').first();
  const passInput = page.locator('input[type="password"]');
  const email = process.env.LH_EMAIL || 'yumofindiamckinney@gmail.com';
  const pass  = process.env.LH_PASS;
  if (!pass) throw new Error('LH_PASS env var required');
  await emailInput.fill(email);
  await passInput.fill(pass);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL('**/dashboard', { timeout: 20000 });

  const session = await page.evaluate(() => {
    const s = localStorage.getItem('ember_simple_auth-session');
    return JSON.parse(s)?.authenticated?.token || '';
  });

  await browser.close();
  console.log(session);
} catch (err) {
  await browser.close();
  process.stderr.write('LOGIN_ERROR: ' + err.message + '\n');
  process.exit(1);
}
