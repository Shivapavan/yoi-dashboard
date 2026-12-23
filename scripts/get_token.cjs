const { chromium } = require('playwright');

(async () => {
  const { isAbsolute, dirname, basename, resolve } = await import('node:path');
  const outputPath = process.env.LIGHTHOUSE_TOKEN_OUTPUT_FILE || '';
  if (!isAbsolute(outputPath) || dirname(outputPath) !== resolve(__dirname, '..') || !/^\.env(?:\.|$)/.test(basename(outputPath)) || basename(outputPath) === '.env.example') {
    process.stderr.write('Set LIGHTHOUSE_TOKEN_OUTPUT_FILE to an ignored .env file in the project root.\n');
    process.exitCode = 1;
    return;
  }
  const signInUrl = process.env.LIGHTHOUSE_SIGN_IN_URL || '';
  const dashboardUrl = process.env.LIGHTHOUSE_DASHBOARD_URL || '';
  let dashboardOrigin;
  try {
    for (const address of [signInUrl, dashboardUrl]) {
      const parsed = new URL(address);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error();
    }
    dashboardOrigin = new URL(dashboardUrl).origin;
  } catch {
    process.stderr.write('Set LIGHTHOUSE_SIGN_IN_URL and LIGHTHOUSE_DASHBOARD_URL to the provider HTTPS pages.\n');
    process.exitCode = 1;
    return;
  }
  const browser = await chromium.launch({
    headless: true,
    executablePath: '/opt/pw-browsers/chromium'
  });
  const context = await browser.newContext();
  const page = await context.newPage();

  try {
    // Navigate to sign-in - it redirects to hub.shift4.com
    await page.goto(signInUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForSelector('input', { timeout: 15000 });
    await page.waitForTimeout(500);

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

    // May need to navigate to lighthouse
    if (new URL(page.url()).origin !== dashboardOrigin) {
      process.stderr.write('Navigating to Lighthouse dashboard...\n');
      await page.goto(dashboardUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(2000);
    }

    // Extract token from localStorage
    const session = await page.evaluate(() => {
      const s = localStorage.getItem('ember_simple_auth-session');
      if (!s) return null;
      try { return JSON.parse(s)?.authenticated?.token || null; } catch { return null; }
    });

    // Also check all localStorage keys
    const lsKeys = await page.evaluate(() => Object.keys(localStorage));

    await browser.close();

    if (session) {
      const { writeFile } = await import('node:fs/promises');
      await writeFile(outputPath, 'LIGHTHOUSE_TOKEN=' + session + '\n', { mode: 0o600, flag: 'wx' });
      process.stderr.write('Token saved to the ignored environment file; it was not printed.\n');
    } else {
      process.stderr.write('TOKEN_EMPTY: No token found in localStorage\n');
      process.exit(1);
    }
  } catch (err) {
    await browser.close();
    process.stderr.write('LOGIN_ERROR: Could not save a fresh token. Check sign-in and the output file path.\n');
    process.exit(1);
  }
})();
