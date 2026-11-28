import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js';
import { chromium } from 'playwright';

// Uses a caller-supplied EPUB; no book text is stored in this repository.
const epubPath = process.argv[2];
if (!epubPath) throw new Error('Usage: node tests/epub-mode-switch.mjs /path/to/test-book.epub');
const archive = new ZipReader(new Uint8ArrayReader(await readFile(epubPath)));
const entries = new Map((await archive.getEntries()).map(entry => [entry.filename, entry]));
const chapters = [5, 6, 7].map(number => {
  const filename = [...entries.keys()].find(name => name.endsWith(`_Chapter_${number}.xhtml`));
  if (!filename) throw new Error(`Could not find chapter ${number} in supplied EPUB`);
  return filename;
});
const source = new URL('../../packages/foliate-js/paginator.js', import.meta.url);
const server = createServer(async (request, response) => {
  try {
    if (request.url === '/paginator.js') { response.setHeader('Content-Type','text/javascript'); response.end(await readFile(source)); return; }
    if (request.url.startsWith('/book/')) {
      const name = decodeURIComponent(new URL(request.url, 'http://localhost').pathname.slice(6));
      const entry = entries.get(name);
      if (!entry || entry.directory) { response.writeHead(404);response.end();return; }
      response.setHeader('Content-Type', name.endsWith('.css') ? 'text/css' : name.endsWith('.jpg') ? 'image/jpeg' : 'application/xhtml+xml');
      response.end(await entry.getData(new Uint8ArrayWriter())); return;
    }
    response.setHeader('Content-Type','text/html');response.end('<!doctype html><style>html,body{margin:0;width:100%;height:100%}</style>');
  } catch { response.writeHead(404);response.end(); }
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
    await page.evaluate(async chapters => {
      await import('/paginator.js');
      const renderer = document.createElement('foliate-paginator');
      renderer.setAttribute('single-section-pagination', '');
      renderer.setAttribute('max-column-count', '1');
      renderer.setAttribute('flow', 'paginated');
      renderer.setAttribute('animated', '');
      document.body.append(renderer); renderer.shadowRoot.querySelector('#container').style.overflowAnchor='none';
      window.reader = renderer;
      renderer.addEventListener('relocate', event => { window.locationInBook = event.detail; });
      renderer.open({dir:'ltr', sections: chapters.map(filename => ({
        load: async () => `/book/${filename}`,
        loadContent: async () => {
          const url = new URL(`/book/${filename}`,location.href).href;
          const html=await (await fetch(url)).text();return html.replace('<head>', `<head><base href="${url}">`);
        },
      }))});
      await renderer.goTo({index:1,anchor:()=>0});
    }, chapters);
    await page.waitForTimeout(1000);
    await page.evaluate(()=>reader.setAttribute('flow','scrolled'));
    await page.waitForTimeout(1000);
    await page.evaluate(()=>{reader.shadowRoot.querySelector('#container').scrollTop+=2;});
    await page.waitForTimeout(1800);
    console.log('After scrolling near chapter start', await page.evaluate(()=>({primary:reader.primaryIndex,visible:locationInBook?.index, contents:reader.getContents().map(v=>v.index)})));
    assert.equal(await page.evaluate(()=>reader.primaryIndex),1,'Prepending chapter 5 must keep chapter 6 visible');
    console.log(`PASS ${viewport.width}px: supplied EPUB chapter 6 stays visible when chapter 5 is prepended`);
    await page.close();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await browser?.close();
  await archive.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
