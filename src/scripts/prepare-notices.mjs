// Collect the notices that accompany the same static reader on Mac, iPhone and iPad.
import { cpSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const src = fileURLToPath(new URL('../', import.meta.url));
const destination = path.join(src, 'app/public/notices');
const foliate = 'packages/foliate-js';
const pdfjs = foliate + '/node_modules/pdfjs-dist';

const files = [
  ['../LICENSE', 'Scholiloquy-AGPL.txt'],
  ['../README.md', 'Scholiloquy-README.md'],
  ['docs/third-party', 'components'],
  ['app/public/fonts/Inter-OFL.txt', 'Inter-OFL.txt'],
  [foliate + '/LICENSE', 'foliate-js-MIT.txt'],
  ...['fflate-LICENSE.txt', 'zip-LICENSE.txt', 'zip-codecs-NOTICES.txt'].map(name => [foliate + '/vendor/' + name, name]),
  [pdfjs + '/LICENSE', 'PDFjs-Apache.txt'],
  [pdfjs + '/cmaps/LICENSE', 'PDFjs-cmaps.txt'],
  ...['LICENSE_FOXIT', 'LICENSE_LIBERATION'].map(name => [pdfjs + '/standard_fonts/' + name, name + '.txt']),
  ...['OPENJPEG', 'PDFJS_OPENJPEG', 'QCMS', 'PDFJS_QCMS'].map(name =>
    [pdfjs + '/wasm/LICENSE_' + name, 'PDFjs-' + name + '.txt']),
];

mkdirSync(destination, { recursive: true });
for (const [source, name] of files) {
  cpSync(path.join(src, source), path.join(destination, name), { recursive: true });
}
