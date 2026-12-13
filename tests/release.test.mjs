import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildRelease, publishedAssets} from '../tools/build-release.mjs';
import {appVersion} from '../release-version.js';

const digest = value => createHash('sha256').update(value).digest('hex');

test('release includes only approved files, with verified digests and a scoped launch URL', async () => {
  const output = await mkdtemp(join(tmpdir(), 'pricecalc-release-test-'));
  try {
    const id = await buildRelease(output);
    assert.ok(id.startsWith(appVersion + '-'));
    assert.deepEqual((await readdir(output)).sort(), ['.nojekyll', 'index.html', 'releases', 'sw.js']);
    const directory = join(output, 'releases', id);
    const files = (await readdir(directory, {recursive: true})).filter(path => path.includes('.')).sort();
    assert.deepEqual(files, [...publishedAssets, 'manifest.webmanifest'].sort());
    assert.ok(!files.some(path => /\.(xlsx|xls|csv|zip)$/i.test(path)));

    const index = await readFile(join(output, 'index.html'), 'utf8');
    assert.match(index, /connect-src 'self'/);
    assert.ok(index.includes('./releases/' + id + '/app.js'));
    assert.ok(index.includes('./releases/' + id + '/manifest.webmanifest'));
    const worker = await readFile(join(output, 'sw.js'), 'utf8');
    const config = JSON.parse(worker.match(/^const release = (.*);$/m)[1]);
    assert.equal(config.id, id);
    assert.equal(config.assets.length, publishedAssets.length + 2);
    for (const {path, sha256} of config.assets) assert.equal(digest(await readFile(join(output, path))), sha256, path);

    const manifest = JSON.parse(await readFile(join(directory, 'manifest.webmanifest'), 'utf8'));
    const manifestURL = 'https://owner.github.io/PriceCalc/releases/' + id + '/manifest.webmanifest';
    assert.equal(new URL(manifest.start_url, manifestURL).href, 'https://owner.github.io/PriceCalc/#search');
    assert.equal(new URL(manifest.scope, manifestURL).href, 'https://owner.github.io/PriceCalc/');
    assert.equal(manifest.display, 'standalone');
    for (const icon of manifest.icons) {
      assert.deepEqual(await readFile(join(directory, icon.src)), await readFile(new URL('../' + icon.src, import.meta.url)));
    }
    await assert.rejects(buildRelease(output), /must be empty/);
  } finally {
    await rm(output, {recursive: true, force: true});
  }
});
