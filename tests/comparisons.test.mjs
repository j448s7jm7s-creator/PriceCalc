import {test} from 'node:test';
import assert from 'node:assert/strict';
import {appendCatalogItems, comparisonChart, comparisonItem, copyComparison, newComparison,
  parseQuantity, reorderItems, snapshotArticle, totalPrice} from '../comparisons.js';

test('rounds line totals to cents and preserves zero and missing prices', () => {
  assert.equal(parseQuantity('1,005'), 1005);
  for (const value of ['0', '1.0005', '-2', 'abc']) assert.throws(() => parseQuantity(value));
  assert.equal(totalPrice(101, 1500), 152);
  assert.equal(totalPrice(1, 500), 1);
  assert.equal(totalPrice(1, 499), 0);
  assert.equal(totalPrice(0, 1000), 0);
  assert.equal(totalPrice(null, 1000), null);
  assert.equal(totalPrice(Number.MAX_SAFE_INTEGER, 2000), null);
});

test('scales and sorts comparable values, honors quantity and VAT, calculates both differences', () => {
  const cheap = comparisonItem({name: 'Б', prices: {gross: 1000, net: 840}, quantityMilli: 2500});
  const high = comparisonItem({name: 'А', prices: {gross: 2000, net: 1680}});
  const zero = comparisonItem({name: 'В', prices: {gross: 0}});
  const otherMode = comparisonItem({name: 'Г', prices: {net: 90}});
  const missing = comparisonItem({name: 'Д'});
  const unknownMode = comparisonItem({name: 'Е', prices: {unspecified: 80}});
  const document = {...newComparison('Тест', {items: [zero, cheap, missing, high, otherMode, unknownMode]}), sort: 'low'};
  let result = comparisonChart(document);
  assert.deepEqual(result.rows.map(row => row.item.name), ['Б', 'А', 'В', 'Д', 'Г', 'Е']);
  assert.deepEqual(result.rows.map(row => row.ratio), [0.5, 1, 0, 0, 0, 0]);
  assert.deepEqual(result.spread, {cents: 1000, percent: 100});
  assert.equal(result.rows.find(row => row.item.id === missing.id).amount, null);
  assert.equal(result.rows.find(row => row.item.id === otherMode.id).alternative.amount, 90);
  assert.equal(result.rows.find(row => row.item.id === unknownMode.id).alternative.label, 'Неуточнен ДДС');
  result = comparisonChart({...document, measure: 'total', sort: 'low'});
  assert.equal(result.rows[0].item.id, high.id);
  assert.equal(result.rows[1].amount, 2500);
  assert.deepEqual(result.spread, {cents: 500, percent: 25});
  result = comparisonChart({...document, mode: 'net'});
  assert.equal(result.rows[0].item.id, otherMode.id);
  result = comparisonChart({...document, baselineId: zero.id});
  assert.deepEqual(result.rows[0].difference, {cents: 1000, percent: null});
  result = comparisonChart({...document, baselineId: missing.id});
  assert.equal(result.rows[0].difference, null);
  assert.equal(comparisonChart({...document, sort: 'high'}).rows[0].item.id, high.id);
  assert.equal(comparisonChart({...document, sort: 'alpha'}).rows[0].item.id, high.id);
});

test('snapshots official prices, keeps originals after editing and appends without catalog duplicates', () => {
  const article = {id: 'demo', catalogId: 'demo-catalog', name: 'Проба',
    individualGrossPriceCents: 1200, individualNetPriceCents: 1000, breakdownNetPriceCents: 850};
  const item = snapshotArticle(article);
  const document = newComparison('Тест', {items: [item]});
  article.individualNetPriceCents = 2000;
  assert.equal(document.items[0].prices.net, 1000);
  assert.equal(appendCatalogItems(document, [snapshotArticle(article)]).added, 0);
  const edited = {...item, prices: {...item.prices, net: 2200}};
  const manual = comparisonItem({name: 'Ръчен'});
  const updated = {...document, items: reorderItems([edited, manual], manual.id, -1), baselineId: edited.id};
  assert.equal(updated.items[0].id, manual.id);
  assert.equal(updated.items[1].original.prices.net, 1000);
  const copy = copyComparison(updated);
  assert.notEqual(copy.id, document.id);
  assert.notEqual(copy.items[1].id, edited.id);
  assert.equal(copy.baselineId, copy.items[1].id);
  assert.equal(copy.items[1].original.prices.net, 1000);
  assert.deepEqual(JSON.parse(JSON.stringify(copy)), copy);
});
