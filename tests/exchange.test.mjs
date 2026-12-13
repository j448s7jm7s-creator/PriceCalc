import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {schemaNames, validateExchange} from '../portable-validator.js';
import {inspectExchange, exchangeFingerprint, makeExport} from '../portable-exchange.js';
import {numericScale} from '../statistic-render.js';
import {statisticMatches} from '../statistics.js';

const schemas = schemaNames.map(name => JSON.parse(readFileSync(new URL('../json/schemas/' + name + '.schema.json', import.meta.url))));
const example = name => readFileSync(new URL('../json/examples/' + name + '.json', import.meta.url), 'utf8');
const validate = (type, data) => validateExchange(JSON.stringify({schemaVersion: 1, type, data}), schemas);

test('validates every supplied sample and the wrapped and unwrapped batch', () => {
  for (const kind of ['catalog', 'article', 'comparison', 'statistic']) {
    assert.equal(validateExchange(example(kind), schemas)[0].type, kind);
  }
  const documents = validateExchange(example('batch'), schemas);
  assert.equal(documents.length, 4);
  assert.deepEqual(validateExchange('\uFEFF' + JSON.stringify(documents), schemas), documents);
});

test('rejects malformed, unsupported and unsafe payloads', () => {
  assert.throws(() => validateExchange('{', schemas), /синтаксис/);
  assert.throws(() => validateExchange('{"schemaVersion":2,"type":"article","data":{"name":"A"}}', schemas), /schemaVersion/);
  assert.throws(() => validate('article', {name: 'A', individualNetPriceCents: 2.5}));
  assert.throws(() => validate('article', {name: 'A', links: ['javascript:alert(1)']}));
  assert.throws(() => validate('article', {name: 'A', links: ['https://user@example.com/']}));
  assert.throws(() => validate('statistic', {title: 'A', blocks: [{type: 'image', image: {kind: 'local', mime: 'image/png', data: 'PGh0bWw+'}}]}));
  assert.throws(() => validate('statistic', {title: 'A', blocks: [{type: 'image', image: {kind: 'local', mime: 'image/svg+xml', data: 'AAAA'}}]}));
  assert.throws(() => validate('statistic', {title: 'A', blocks: [{type: 'table', columns: ['A'], rows: [[1, 2]]}]}));
  assert.throws(() => validate('statistic', {title: 'A', blocks: [{type: 'pie', unit: '%', values: [{label: 'A', value: -1}]}]}));
  assert.throws(() => validate('comparison', {title: 'A', baselineId: 'missing', items: [{name: 'B'}]}));
});

test('export retains embedded images, table colors and original price snapshots', () => {
  const stat = JSON.parse(example('statistic')).data;
  const statOut = makeExport({type: 'statistic', record: {...stat, folderId: 'b'},
    folders: [{id: 'a', name: 'Примери', parentId: null}, {id: 'b', name: 'Производство', parentId: 'a'}]}, schemas);
  assert.deepEqual(validateExchange(JSON.stringify(statOut), schemas)[0].data.blocks, stat.blocks);
  assert.deepEqual(statOut.data.folderPath, stat.folderPath);
  const comparison = JSON.parse(example('comparison')).data;
  comparison.items[0].original = {name: 'Снимка', prices: {gross: 900}, capturedAt: '2026-01-15T00:00:00Z'};
  const cmpOut = makeExport({type: 'comparison', record: comparison, folders: []}, schemas);
  assert.equal(validateExchange(JSON.stringify(cmpOut), schemas)[0].data.items[0].original.prices.gross, 900);
  assert.equal(cmpOut.data.items[0].prices.gross, 1500);
});

test('suggests a unique catalogue link and leaves ambiguous hints unlinked', () => {
  const docs = validateExchange(example('comparison'), schemas);
  const data = {catalogs: [], comparisons: [], articles: [{id: 'one', name: 'Local', code: 'SYN-A500'}]};
  const preview = inspectExchange(docs, data);
  assert.deepEqual(preview[0].suggestions.map(({id}) => id), ['one']);
  data.articles.push({id: 'two', name: 'Other', orderCode: '00012'});
  const ambiguous = inspectExchange(docs, data);
  assert.equal(ambiguous[0].suggestions.length, 0);
  assert.notEqual(exchangeFingerprint(ambiguous), exchangeFingerprint(preview));
});

test('uses a common signed axis and searches labels, cells and formatted content', () => {
  const scale = numericScale([{value: -2.5}, {value: 0}, {value: 7.5}]);
  assert.equal(scale.zero, 0.25);
  assert.equal(scale.at(-2.5), 0);
  assert.equal(scale.at(7.5), 1);
  assert.equal(numericScale([{value: 0}]).at(0), 0);
  const stat = JSON.parse(example('statistic')).data;
  assert.ok(statisticMatches(stat, 'Следващо kWh'));
  assert.ok(!statisticMatches(stat, 'несъществуващ'));
});
