import {createHash} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {appVersion} from '../release-version.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha256 = value => createHash('sha256').update(value).digest('hex');

export const publishedAssets = [
  'app.js', 'styles.css', 'release-version.js', 'update-ui.js', 'db.js',
  'import-ui.js', 'import-model.js', 'import-adapters.js', 'blum-adapter.js', 'import-worker.js',
  'search-ui.js', 'search-worker.js', 'search-index.js', 'search-prices.js', 'movento-dimensions.js',
  'comparisons.js', 'comparison-db.js', 'comparison-ui.js', 'portable-safety.js', 'portable-validator.js',
  'portable-exchange.js', 'portable-ui.js', 'statistics.js', 'statistics-ui.js', 'statistic-render.js',
  'backup.js', 'backup-zip.js', 'backup-ui.js', 'PRICECALC_JSON_GUIDE.md',
  'json/examples/article.json', 'json/examples/batch.json', 'json/examples/catalog.json',
  'json/examples/comparison.json', 'json/examples/statistic.json',
  'json/schemas/article.schema.json', 'json/schemas/batch.schema.json', 'json/schemas/catalog.schema.json',
  'json/schemas/common.schema.json', 'json/schemas/comparison.schema.json', 'json/schemas/statistic.schema.json',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch.png', 'icons/maskable.png',
  'icons/favicon.ico', 'icons/original.png',
  'ksh-pdf.js', 'ksh-pdf-links.js', 'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/PDFJS-LICENSE.txt',
  'vendor/pdf-fonts/FoxitDingbats.pfb',
  'vendor/pdf-fonts/FoxitFixed.pfb',
  'vendor/pdf-fonts/FoxitFixedBold.pfb',
  'vendor/pdf-fonts/FoxitFixedBoldItalic.pfb',
  'vendor/pdf-fonts/FoxitFixedItalic.pfb',
  'vendor/pdf-fonts/FoxitSerif.pfb',
  'vendor/pdf-fonts/FoxitSerifBold.pfb',
  'vendor/pdf-fonts/FoxitSerifBoldItalic.pfb',
  'vendor/pdf-fonts/FoxitSerifItalic.pfb',
  'vendor/pdf-fonts/FoxitSymbol.pfb',
  'vendor/pdf-fonts/LICENSE_FOXIT.txt',
  'vendor/pdf-fonts/LICENSE_LIBERATION.txt',
  'vendor/pdf-fonts/LiberationSans-Bold.ttf',
  'vendor/pdf-fonts/LiberationSans-BoldItalic.ttf',
  'vendor/pdf-fonts/LiberationSans-Italic.ttf',
  'vendor/pdf-fonts/LiberationSans-Regular.ttf',
  'vendor/xlsx.core.min.js', 'vendor/SHEETJS-LICENSE.txt',
];

export async function buildRelease(destination) {
  if (!/^\d+\.\d+\.\d+$/.test(appVersion)) throw new Error('Expected a stable version number.');
  await mkdir(destination, {recursive: true});
  if ((await readdir(destination)).length) throw new Error('The output directory must be empty.');

  const files = new Map();
  for (const path of publishedAssets) files.set(path, await readFile(resolve(root, path)));
  const manifest = JSON.parse(await readFile(resolve(root, 'manifest.webmanifest'), 'utf8'));
  delete manifest.id;
  manifest.start_url = '../../#search';
  manifest.scope = '../../';
  files.set('manifest.webmanifest', Buffer.from(JSON.stringify(manifest) + '\n'));
  const indexSource = await readFile(resolve(root, 'index.html'), 'utf8');
  const workerSource = await readFile(resolve(root, 'sw.js'), 'utf8');
  const buildHash = sha256(JSON.stringify([sha256(indexSource), sha256(workerSource),
    [...files].map(([path, value]) => [path, sha256(value)])]));
  const id = appVersion + '-' + buildHash.slice(0, 16);
  const directory = 'releases/' + id;
  const assets = [...files].map(([name, value]) => ({path: directory + '/' + name, sha256: sha256(value)}));

  const index = indexSource.replace(/\b(href|src)="\.\/([^"]+)"/g, (original, attribute, name) => {
    if (!files.has(name)) throw new Error('Unlisted asset referenced by index.html: ' + name);
    return attribute + '="./' + directory + '/' + name + '"';
  });
  const workerMarker = '/* PRICECALC_RELEASE */ null';
  if (!workerSource.includes(workerMarker)) throw new Error('Release manifest placeholder missing.');
  const worker = workerSource.replace(workerMarker, JSON.stringify({
    id, assets: [{path: 'index.html', sha256: sha256(index)}, ...assets],
  }));

  for (const [name, value] of files) {
    const target = resolve(destination, directory, name);
    await mkdir(dirname(target), {recursive: true});
    await writeFile(target, value);
  }
  await writeFile(resolve(destination, 'index.html'), index);
  await writeFile(resolve(destination, 'sw.js'), worker);
  await writeFile(resolve(destination, '.nojekyll'), '');
  return id;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const destination = resolve(process.argv[2] ?? 'dist');
  console.log('PriceCalc ' + await buildRelease(destination) + ' → ' + destination);
}
