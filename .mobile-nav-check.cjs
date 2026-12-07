const { chromium } = require('E:/SHOSHA/razer scamer/node_modules/playwright-core');
const assert = require('node:assert/strict');
(async () => {
  const browser = await chromium.launch({ headless: true });
  const results = [];
  try {
    for (const language of ['en', 'ar']) {
      for (const width of [320, 375, 390, 768, 1023]) {
        const page = await browser.newPage({ viewport: { width, height: 800 } });
        await page.goto(`http://127.0.0.1:5174/.mobile-nav-check.html?lang=${language}`);
        const nav = page.locator('nav').last();
        await nav.waitFor();
        const plus = nav.locator('button').nth(1);
        const box = await plus.boundingBox();
        results.push({
          language,
          width,
          check: 'plus centered',
          pass: Math.abs(box.x + box.width / 2 - width / 2) < 1,
          actual: box.x + box.width / 2,
        });
        const tabs = nav.locator('ul > li');
        const home = await tabs
          .nth(0)
          .locator('a')
          .evaluate((el) => ({
            height: el.getBoundingClientRect().height,
            font: getComputedStyle(el).fontSize,
          }));
        for (const index of [1, 3]) {
          const tab = tabs.nth(index);
          const trigger = tab.locator('button');
          const style = await trigger.evaluate((el) => ({
            height: el.getBoundingClientRect().height,
            font: getComputedStyle(el).fontSize,
          }));
          results.push({
            language,
            width,
            check: `tab ${index} matches home`,
            pass: style.height === home.height && style.font === home.font,
            actual: { home, style },
          });
          await trigger.click();
          await page.waitForTimeout(250);
          const panel = tab.locator('div').first();
          const bounds = await panel.boundingBox();
          results.push({
            language,
            width,
            check: `menu ${index} in viewport`,
            pass: bounds.x >= 8 && bounds.x + bounds.width <= width - 8 && bounds.y >= 0,
            actual: bounds,
          });
          if (process.argv.includes('--baseline')) {
            console.log(JSON.stringify(results, null, 2));
            assert.ok(results.every((result) => result.pass));
          }
          const target = tab.locator('a').first();
          await target.click();
          results.push({
            language,
            width,
            check: `menu ${index} closes on selection`,
            pass: (await trigger.getAttribute('aria-expanded')) === 'false',
          });
        }
        await plus.click();
        await page.getByRole('dialog').waitFor();
        results.push({
          language,
          width,
          check: 'quick add opens',
          pass: await page.getByRole('dialog').isVisible(),
        });
        await page.close();
      }
    }
    const desktop = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await desktop.goto('http://127.0.0.1:5174/.mobile-nav-check.html');
    results.push({
      check: 'desktop sidebar visible and mobile nav hidden',
      pass:
        (await desktop.locator('aside').isVisible()) &&
        !(await desktop.locator('nav').last().isVisible()),
    });
    console.log(
      JSON.stringify({ total: results.length, failed: results.filter((r) => !r.pass) }, null, 2),
    );
    assert.equal(results.filter((r) => !r.pass).length, 0);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
