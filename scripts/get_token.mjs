import { chromium } from 'playwright';

const LH_EMAIL    = process.env.LIGHTHOUSE_EMAIL    || ''
const LH_PASSWORD = process.env.LIGHTHOUSE_PASSWORD || ''
if (!LH_EMAIL || !LH_PASSWORD) {
  process.stderr.write('ERROR: LIGHTHOUSE_EMAIL and LIGHTHOUSE_PASSWORD env vars required\n')
  process.exit(1)
}

const browser = await chromium.launch({ headless: true, executablePath: '/opt/pw-browsers/chromium' });
const page = await browser.newPage();
const SCRATCHPAD = process.env.SCRATCHPAD_DIR || '/tmp';

try {
  await page.goto('https://lh.shift4.com/sign-in', { waitUntil: 'load', timeout: 45000 });

  const emailInput = page.locator('input').first();
  const passInput = page.locator('input[type="password"]');
  await emailInput.fill(LH_EMAIL);
  await passInput.fill(LH_PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();

  try {
    await page.waitForURL('**/dashboard', { timeout: 20000 });
  } catch (e) {
    // Maybe URL doesn't change to /dashboard — check localStorage anyway
  }

  await page.waitForTimeout(3000);

  const session = await page.evaluate(() => {
    const s = localStorage.getItem('ember_simple_auth-session');
    return JSON.parse(s)?.authenticated?.token || '';
  });

  if (!session) {
    await page.screenshot({ path: `${SCRATCHPAD}/login_debug.png` });
    process.stderr.write('ERROR: token is empty after login. Screenshot saved.\n');
    process.exit(1);
  }

  process.stdout.write(session + '\n');
} catch (err) {
  process.stderr.write('ERROR: ' + err.message + '\n');
  try {
    await page.screenshot({ path: `${SCRATCHPAD}/login_debug.png` });
  } catch {}
  process.exit(1);
} finally {
  await browser.close();
}
