import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

const source = new URL('../../packages/foliate-js/paginator.js', import.meta.url);
const server = createServer(async (request, response) => {
  response.setHeader('Content-Type', request.url === '/paginator.js' ? 'text/javascript' : 'text/html');
  response.end(request.url === '/paginator.js' ? await readFile(source) : '<!doctype html><style>html,body{margin:0;width:100%;height:100%}</style>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const executablePath = process.env.CHROMIUM_PATH || [
  '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find(existsSync);
let browser;
try {
  browser = await chromium.launch({ headless: true, ...(executablePath && { executablePath }) });
  for (const viewport of [{ width: 390, height: 700 }, { width: 900, height: 650 }]) {
    const page = await browser.newPage({ viewport });
    page.on('pageerror', error => console.error('Browser error:', error.message));
    page.on('console', message => { if (message.type() === 'error') console.error(message.text()); });
    console.log('Testing viewport', viewport.width);
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    await page.evaluate(async () => {
      await import('/paginator.js');
      const renderer = document.createElement('foliate-paginator');
      renderer.setAttribute('single-section-pagination', '');
      renderer.setAttribute('max-column-count', '1');
      renderer.setAttribute('flow', 'paginated');
      renderer.setAttribute('animated', '');
      document.body.append(renderer);
      window.reader = renderer;
      renderer.addEventListener('relocate', event => { window.locationInBook = event.detail; });
      renderer.open({ dir: 'ltr', sections: Array.from({ length: 3 }, (_, index) => ({
        load: async () => 'about:blank',
        loadContent: async () => `<!doctype html><title>Chapter ${index + 1}</title><h1>Chapter ${index + 1}</h1>${'<p>A sample paragraph with enough words for several pages of reading.</p>'.repeat(65)}`,
      })) });
      await Promise.race([renderer.goTo({ index: 0, anchor: () => 1 }), new Promise((_, reject) => setTimeout(() => reject(new Error('Initial chapter did not load')), 10000))]);
    });
    await page.waitForFunction(() => window.locationInBook?.index === 0);
    assert.equal(await page.evaluate(() => reader.noPreload), true);
    // Finger jitter during a tap must not cancel the browser's click. Android
    // WebView otherwise treats these taps as chapter-local swipe gestures.
    const jitterCancelled = await page.evaluate(() => {
      const doc = reader.getContents()[0].doc;
      const touch = (type, x) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        Object.defineProperties(event, {
          changedTouches: { value: [{ screenX: x, screenY: 200 }] },
          touches: { value: [{ screenX: x, screenY: 200 }] },
        });
        doc.dispatchEvent(event);
        return event.defaultPrevented;
      };
      touch('touchstart', 300);
      const cancelled = [touch('touchmove', 298), touch('touchmove', 296)];
      touch('touchend', 296);
      touch('touchstart', 300);
      const dragCancelled = touch('touchmove', 270);
      touch('touchend', 270);
      return { cancelled, dragCancelled };
    });
    assert.deepEqual(jitterCancelled.cancelled, [false, false], 'Small tap movements must preserve the native click');
    assert.equal(jitterCancelled.dragCancelled, true, 'A real drag must still use swipe handling');
    await page.waitForTimeout(400);
    // A left swipe at the final page advances to the next chapter.
    await page.evaluate(async () => { await reader.goTo({ index: 0, anchor: () => 1 }); reader.snap(20, 0, 400, 0, 20); });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await page.waitForFunction(() => window.locationInBook?.index === 1);
    await page.evaluate(() => reader.snap(-20, 0, -400, 0, 20));
    await page.waitForFunction(() => window.locationInBook?.index === 0);
    // Page-turn taps use next()/prev() with section changes allowed.
    await page.evaluate(async () => { await reader.goTo({ index: 0, anchor: () => 1 }); await reader.next(); });
    await page.waitForFunction(() => window.locationInBook?.index === 1);
    await page.evaluate(async () => { await reader.goTo({ index: 1, anchor: () => 0 }); await reader.prev(); });
    await page.waitForFunction(() => window.locationInBook?.index === 0);
    // WebKit lacks Chromium's automatic anchoring when a previous chapter is
    // prepended. Compensate for its height instead of jumping back a chapter.
    await page.evaluate(async () => {
      await reader.goTo({ index: 1, anchor: () => 0 });
      reader.shadowRoot.querySelector('#container').style.overflowAnchor = 'none';
      reader.setAttribute('flow', 'scrolled');
    });
    await page.waitForTimeout(700);
    const beforePrepend = await page.evaluate(() => {
      reader.shadowRoot.querySelector('#container').scrollTop += 2;
      return reader.getContents().find(item => item.index === 1).doc.defaultView.frameElement.parentElement.getBoundingClientRect().top;
    });
    await page.waitForFunction(() => reader.getContents().some(item => item.index === 0));
    await page.waitForTimeout(400);
    assert.equal(await page.evaluate(() => reader.primaryIndex), 1,
      'Prepending the previous chapter must preserve the visible chapter');
    const afterPrepend = await page.evaluate(() => reader.getContents().find(item => item.index === 1).doc.defaultView.frameElement.parentElement.getBoundingClientRect().top);
    assert.ok(Math.abs(afterPrepend - beforePrepend) <= 2, 'Prepending must preserve the screen position within 2px');
    await page.evaluate(async () => {
      reader.setAttribute('flow', 'paginated');
      await reader.goTo({ index: 0, anchor: () => 1 });
    });
    // Switching to scrolling must preload the next chapter without a tap.
    await page.evaluate(() => reader.setAttribute('flow', 'scrolled'));
    // Let iframe loading, font metrics and the debounced anchor settle before scrolling.
    await page.waitForTimeout(500);
    await page.waitForFunction(() => reader.getContents().some(item => item.index === 1));
    assert.equal(await page.evaluate(() => reader.noPreload), false);
    await page.evaluate(() => {
      const second = reader.getContents().find(item => item.index === 1).doc.defaultView.frameElement.parentElement;
      reader.shadowRoot.querySelector('#container').scrollTop = second.offsetTop + 50;
    });
    await page.waitForFunction(() => window.locationInBook?.index === 1);
    await page.waitForTimeout(300);
    await page.evaluate(() => { reader.shadowRoot.querySelector('#container').scrollTop += 2; });
    await page.waitForFunction(() => reader.primaryIndex === 1);
    // Switch immediately after crossing a chapter, before the debounced scroll
    // handler has updated primaryIndex/anchor. Preserve the visible chapter.
    await page.waitForFunction(() => reader.getContents().some(item => item.index === 2));
    await page.evaluate(() => {
      const third = reader.getContents().find(item => item.index === 2).doc.defaultView.frameElement.parentElement;
      reader.shadowRoot.querySelector('#container').scrollTop = third.offsetTop + 150;
      reader.setAttribute('flow', 'paginated');
    });
    await page.waitForTimeout(500);
    assert.equal(await page.evaluate(() => reader.primaryIndex), 2,
      'Switching modes must retain the visible chapter before scroll tracking settles');
    await page.evaluate(async () => {
      await reader.goTo({ index: 1, anchor: () => 0 });
      reader.setAttribute('flow', 'scrolled');
    });
    await page.waitForTimeout(500);
    // Returning to pages drops adjacent chapters, including pending loads.
    await page.evaluate(() => reader.setAttribute('flow', 'paginated'));
    await page.waitForFunction(() => reader.getContents().length === 1 && reader.getContents()[0].index === 1);
    await page.evaluate(() => reader.setAttribute('flow', 'scrolled'));
    // Let iframe loading, font metrics and the debounced anchor settle before scrolling.
    await page.waitForTimeout(500);
    await page.waitForFunction(() => reader.getContents().some(item => item.index === 2));
    await page.evaluate(() => {
      const third = reader.getContents().find(item => item.index === 2).doc.defaultView.frameElement.parentElement;
      reader.shadowRoot.querySelector('#container').scrollTop = third.offsetTop + 50;
    });
    await page.waitForTimeout(300);
    await page.evaluate(() => { reader.shadowRoot.querySelector('#container').scrollTop += 2; });
    await page.waitForFunction(() => window.locationInBook?.index === 2 && reader.primaryIndex === 2);
    // Reapplying the same mode (as control bars toggle) must not reanchor.
    const repeatedModePosition = await page.evaluate(() => {
      const container = reader.shadowRoot.querySelector('#container');
      container.scrollTop += 150;
      const before = container.scrollTop;
      reader.setAttribute('flow', 'scrolled');
      return { before, after: container.scrollTop };
    });
    assert.equal(repeatedModePosition.after, repeatedModePosition.before);
    for (let toggle = 0; toggle < 3; toggle++) {
      await page.evaluate(() => reader.setAttribute('flow', 'paginated'));
      await page.waitForTimeout(100);
      assert.equal(await page.evaluate(() => reader.primaryIndex), 2);
      await page.evaluate(() => reader.setAttribute('flow', 'scrolled'));
      await page.waitForTimeout(150);
      assert.equal(await page.evaluate(() => reader.primaryIndex), 2);
    }
    // Swiping past either end of the book must stay on readable content.
    await page.evaluate(async () => {
      reader.setAttribute('flow', 'paginated');
      await reader.goTo({ index: 2, anchor: () => 1 });
      await reader.snap(20, 0, 400, 0, 20);
    });
    assert.equal(await page.evaluate(() => reader.primaryIndex), 2);
    assert.equal(await page.evaluate(() => reader.page <= reader.pages - 2), true);
    await page.evaluate(async () => {
      await reader.goTo({ index: 0, anchor: () => 0 });
      await reader.snap(-20, 0, -400, 0, 20);
    });
    assert.equal(await page.evaluate(() => reader.primaryIndex), 0);
    assert.equal(await page.evaluate(() => reader.page), 1);
    console.log(`PASS ${viewport.width}px: boundary taps, continuous chapter scrolling, mode changes and left/right chapter swipes`);
    await page.close();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
