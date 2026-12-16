import {test} from 'node:test';
import assert from 'node:assert/strict';
import {discountBasisPoints, priceQuote} from '../search-prices.js';
import {snapshotArticle} from '../comparisons.js';
import {backupStores, encodeBackup, inspectBackup} from '../backup.js';
import {readBackupZip, writeBackupZip} from '../backup-zip.js';

test('quotes use the selected tax basis, fixed decimals and override order', () => {
  const article = {name: 'SYN-A', listGrossPriceCents: 12000, listNetPriceCents: 10000,
    individualGrossPriceCents: 9600, individualNetPriceCents: 8000, discount: 20};
  assert.equal(discountBasisPoints('12,50'), 1250);
  assert.equal(discountBasisPoints(''), null);
  assert.equal(discountBasisPoints('0'), 0);
  for (const invalid of ['100,01', '101', '-0,1', '12,345', '8%']) assert.throws(() => discountBasisPoints(invalid));
  assert.equal(priceQuote(article, 'gross').amount, 9600);
  assert.equal(priceQuote(article, 'gross').discountBps, 2000);
  const gross = priceQuote(article, 'gross', 2500);
  assert.equal(gross.amount, 9000);
  assert.equal(gross.individual, 9600);
  assert.equal(gross.regular.amount, 12000);
  assert.equal(gross.estimate, true);
  assert.equal(priceQuote(article, 'net', 2500).amount, 7500);
  assert.equal(priceQuote({...article, quoteDiscountBps: 0}, 'gross', 2500).amount, 12000);
  assert.equal(priceQuote({...article, quoteDiscountBps: 10000}, 'gross').comparable, false);
  assert.equal(snapshotArticle({...article, quoteDiscountBps: 2500}).original.prices.gross, 9600);
});

test('handle one-cent rounding, missing VAT modes and the verified supplier VAT rate', () => {
  assert.equal(priceQuote({listNetPriceCents: 101}, 'net', 5000).amount, 51);
  assert.equal(priceQuote({listNetPriceCents: 200}, 'gross', 5000).amount, null);
  assert.equal(priceQuote({priceCents: 101}, 'gross', 5000).amount, 51);
  assert.equal(priceQuote({priceCents: 101}, 'gross', 5000).comparable, false);
  const blum = {importKey: 'gstroy-blum-v20:external:SYN', listNetPriceCents: 10001, individualGrossPriceCents: 9601};
  assert.equal(priceQuote(blum, 'gross', 2000).regular.amount, 12001);
  assert.equal(priceQuote(blum, 'gross', 2000).amount, 9601);
  assert.equal(priceQuote({individualGrossPriceCents: 1000}, 'gross', 1000).estimate, false);
});

const fixture = () => ({
  ...Object.fromEntries(backupStores.map(store => [store, []])),
  settings: [{key: 'theme', value: 'dark'}, {key: 'priceMode', value: 'net'}],
  catalogs: [{id: 'c', name: 'Проба', quoteDiscountBps: 1250}],
  articles: [{id: 'a', catalogId: 'c', name: 'Пробен артикул', quoteDiscountBps: 0, listNetPriceCents: 55}],
  priceHistory: [{id: 4, articleId: 'a', before: {listNetPriceCents: 50}, after: {listNetPriceCents: 55}}],
  comparisonFolders: [{id: 'f', parentId: null, name: 'Папка'}],
  comparisons: [{id: 'd', title: 'Проба', schemaVersion: 1, mode: 'gross', tags: [], folderId: 'f',
    visible: {}, items: [{id: 'first', name: 'Пробен артикул', quantityMilli: 1000, prices: {gross: 70},
      original: {prices: {gross: 75}}}]}],
});

test('round-trips full workspace including discounts, existing history and snapshots', async () => {
  const workspace = fixture();
  const bytes = await encodeBackup(workspace);
  assert.deepEqual([...bytes.slice(0, 4)], [0x50, 0x4b, 3, 4]);
  const result = await inspectBackup(bytes);
  assert.deepEqual(result.records, workspace);
  assert.equal(result.counts.priceHistory, 1);
});

test('rejects CRC corruption, re-packed SHA mismatch, unsupported versions and broken references', async () => {
  const archive = await encodeBackup(fixture());
  const corrupt = archive.slice();
  corrupt[60] ^= 1;
  await assert.rejects(inspectBackup(corrupt), /ZIP файлът/);
  const entries = readBackupZip(archive);
  const payload = JSON.parse(new TextDecoder().decode(entries['data.json']));
  payload.articles[0].listNetPriceCents = 99;
  entries['data.json'] = new TextEncoder().encode(JSON.stringify(payload));
  await assert.rejects(inspectBackup(writeBackupZip(entries)), /SHA-256/);
  const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
  manifest.formatVersion = 2;
  entries['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
  await assert.rejects(inspectBackup(writeBackupZip(entries)), /версия/);
  const orphan = fixture();
  orphan.catalogs = [];
  await assert.rejects(encodeBackup(orphan), /без име или каталог/);
  const cycle = fixture();
  cycle.comparisonFolders[0].parentId = 'f';
  await assert.rejects(encodeBackup(cycle), /йерархия/);
});

test('recognized storefront prices include VAT and explicit values keep precedence', () => {
  const product = {externalId: 'balkanyug:product:42', listPriceCents: 690};
  assert.equal(priceQuote(product, 'gross').amount, 690);
  assert.equal(priceQuote(product, 'gross').description, 'Редовна · с ДДС');
  assert.equal(priceQuote(product, 'net').amount, 575);
  assert.equal(priceQuote({...product, listGrossPriceCents: 700, listNetPriceCents: 580}, 'net').amount, 580);
  assert.equal(priceQuote({supplier: 'Балкан Юг', listPriceCents: 690}, 'gross').regular.taxed, false);
});
