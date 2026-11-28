const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/opt/pw-browsers/chromium',
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // Navigate to sign-in - it redirects to hub.shift4.com
    await page.goto('https://lh.shift4.com/sign-in', { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('input', { timeout: 15000 });
    await page.waitForTimeout(500);

    process.stderr.write(`Current URL: ${page.url()}\n`);
    const inputCount = await page.locator('input').count();
    process.stderr.write(`Found ${inputCount} inputs\n`);

    // Fill the form (hub.shift4.com sign-in) — credentials from env vars
    const email = process.env.LIGHTHOUSE_EMAIL || '';
    const pass  = process.env.LIGHTHOUSE_PASS  || '';
    if (!email || !pass) {
      process.stderr.write('LIGHTHOUSE_EMAIL and LIGHTHOUSE_PASS must be set\n');
      process.exit(1);
    }
    const inputs = await page.locator('input').all();
    if (inputs.length >= 2) {
      await inputs[0].fill(email);
      await inputs[1].fill(pass);
    } else {
      process.stderr.write('Not enough inputs found\n');
      process.exit(1);
    }

    // Click sign in button
    const signInBtn = page.getByRole('button', { name: /sign.?in/i });
    await signInBtn.click();

    process.stderr.write('Clicked sign in, waiting for navigation...\n');

    // Wait for redirect after login
    await page.waitForNavigation({ timeout: 30000 });
    process.stderr.write(`After login URL: ${page.url()}\n`);

    // May need to navigate to lighthouse
    if (!page.url().includes('lh.shift4.com')) {
      process.stderr.write('Navigating to Lighthouse dashboard...\n');
      await page.goto('https://lh.shift4.com/dashboard', { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(2000);
      process.stderr.write(`Lighthouse URL: ${page.url()}\n`);
    }

    // Extract token from localStorage
    const session = await page.evaluate(() => {
      const s = localStorage.getItem('ember_simple_auth-session');
      if (!s) return null;
      try { return JSON.parse(s)?.authenticated?.token || null; } catch { return null; }
    });

    // Also check all localStorage keys
    const lsKeys = await page.evaluate(() => Object.keys(localStorage));
    process.stderr.write(`localStorage keys: ${lsKeys.join(', ')}\n`);

    await browser.close();

    if (session) {
      process.stdout.write(session + '\n');
    } else {
      process.stderr.write('TOKEN_EMPTY: No token found in localStorage\n');
      process.exit(1);
    }
  } catch (err) {
    try { await page.screenshot({ path: '/tmp/login_debug.png' }); } catch {}
    await browser.close();
    process.stderr.write('LOGIN_ERROR: ' + err.message + '\n');
    process.exit(1);
  }
})();
