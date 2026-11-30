'use strict';
// Visual QA of exported real component markup. No HTTP listener, DB or application server.
const fs = require('node:fs'),
  path = require('node:path');
const ROOT = path.resolve(__dirname, '../..'),
  OUT = path.join(ROOT, '.tmp/admin-ui-qa');
const SCENES = ['overview', 'readiness', 'products', 'member-detail', 'member-action'];
async function render() {
  const executablePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  if (!fs.existsSync(executablePath))
    throw Error('Installed Chrome required; no browser download is performed');
  for (const name of SCENES)
    if (!fs.existsSync(path.join(OUT, name + '.html')))
      throw Error('Export component markup first with ADMIN_UI_EXPORT=1');
  const { chromium } = require('playwright-core');
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--disable-gpu', '--no-first-run', '--no-default-browser-check'],
  });
  const reports = [];
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 });
    await context.route('**/*', (route) => route.abort());
    for (const name of SCENES)
      for (const width of [1440, 390]) {
        const page = await context.newPage();
        await page.setViewportSize({ width, height: width === 390 ? 844 : 1100 });
        await page.setContent(fs.readFileSync(path.join(OUT, name + '.html'), 'utf8'), {
          waitUntil: 'domcontentloaded',
        });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.evaluate(() => {
          const dialog = document.querySelector('dialog[data-qa-open]');
          if (dialog) dialog.showModal();
        });
        const metrics = await page.evaluate(() => ({
          viewport: innerWidth,
          document: document.documentElement.scrollWidth,
          horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
          mainWidth: document.querySelector('main').getBoundingClientRect().width,
          visibleHeading: Array.from(document.querySelectorAll('h1')).map((el) => el.textContent),
          dialog: (() => {
            const dialog = document.querySelector('dialog[open]');
            if (!dialog) return null;
            const bounds = dialog.getBoundingClientRect();
            return {
              fitsViewport: bounds.left >= 0 && bounds.right <= innerWidth && bounds.top >= 0 && bounds.bottom <= innerHeight,
              horizontalOverflow: dialog.scrollWidth > dialog.clientWidth,
              focusInside: dialog.contains(document.activeElement),
            };
          })(),
        }));
        const file = path.join(OUT, `${name}-${width}.png`);
        await page.screenshot({ path: file, fullPage: true });
        reports.push({ name, width, file, ...metrics });
        await page.close();
      }
    fs.writeFileSync(path.join(OUT, 'visual-report.json'), JSON.stringify(reports, null, 2));
    if (reports.some((r) => r.horizontalOverflow || (r.dialog && (!r.dialog.fitsViewport || r.dialog.horizontalOverflow || !r.dialog.focusInside))))
      throw Error('Unexpected horizontal overflow; inspect visual-report.json');
    return reports;
  } finally {
    await browser.close();
  }
}
if (require.main === module) {
  const args = process.argv.slice(2);
  if (!args.length || (args.length === 1 && args[0] === '--plan'))
    console.log(
      JSON.stringify(
        {
          mode: 'PLAN_ONLY',
          listener: false,
          database: false,
          note: 'Use --render only after exporting synthetic component markup; this launches headless Chrome for local screenshots.',
        },
        null,
        2,
      ),
    );
  else if (args.length === 1 && args[0] === '--render')
    render()
      .then((result) => console.log(JSON.stringify(result, null, 2)))
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  else {
    console.error('Use --plan or --render');
    process.exitCode = 1;
  }
}
module.exports = { render };
