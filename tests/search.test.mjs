import {test} from 'node:test';
import assert from 'node:assert/strict';
import {projectArticles, SearchIndex} from '../search-index.js';
import {articlePrice} from '../search-prices.js';

const products = [
  {id: 'target', name: 'МОВЕНТО 500 мм БЯЛО', catalogId: 'one', category: 'Водачи', subcategory: 'Пълно изтегляне',
    manufacturer: 'Blum', supplier: 'Доставчик 1', kind: 'kit', code: 'DEMO.001',
    orderCode: '15921', barcode: '0001234', individualGrossPriceCents: 1500, individualNetPriceCents: 1250,
    breakdownNetPriceCents: 100, updatedDate: '01.06.2026'},
  {id: 'other', name: 'MOVENTO 550 mm', catalogId: 'one', category: 'Водачи', subcategory: 'Пълно изтегляне',
    manufacturer: 'Blum', supplier: 'Доставчик 2', kind: 'component',
    individualGrossPriceCents: 1100, individualNetPriceCents: 920, updatedDate: '15.07.2026'},
  {id: 'zero', name: 'MOVENTO 450 mm', catalogId: 'two', category: 'Водачи', manufacturer: 'Blum',
    individualGrossPriceCents: 0, grossPriceCents: 800, updatedDate: '2026-03-03'},
  {id: 'missing', name: 'MOVENTO 500°', catalogId: 'one', category: 'Панти', manufacturer: 'Blum',
    description: 'Тест с число 15921'},
  {id: 'metric', name: 'MOVENTO 50 cm', catalogId: 'two', category: 'Водачи', manufacturer: 'Blum',
    individualGrossPriceCents: 1300, individualNetPriceCents: 1080},
  {id: 'antaro', name: 'Антаро бяло 500мм'},
  {id: 'hinge', name: 'Панта 110°', specifications: 'Отваряне 110 градуса'},
  {id: 'hinge-other', name: 'Панта 105°'},
  {id: 'tandem', name: 'ТАНДЕМ ПЪЛНО'},
  {id: 'merivo', name: 'МЕРИВО СИВО'},
  {id: 'aventos', name: 'Авентос HK-TOP'},
  {id: 'rect', name: 'Скоба 500х400 мм'},
  {id: 'rect-other', name: 'Скоба 550×400 мм'},
  {id: 'spec', name: 'Поставка', description: 'Матово покритие', specifications: 'Усилен профил', dimensions: '18,5 мм'},
];
const index = new SearchIndex(projectArticles(products), [{id: 'one', name: 'Склад София'}, {id: 'two', name: 'Склад Варна'}]);
const ids = (query, options) => index.search({query, ...options}).ids;

test('combines reorder, transliteration, mixed scripts, synonyms, partial words and spelling errors', () => {
  for (const [query, expected] of [
    ['500 movento', 'target'], ['movento 500', 'target'], ['мoвенто 500', 'target'],
    ['mvoento 500', 'target'], ['novento 500', 'target'], ['moven 500', 'target'],
    ['тандем пълно', 'tandem'], ['tandem palno', 'tandem'], ['antaro bqlo 500', 'antaro'],
    ['антаро бяло 500', 'antaro'], ['merivo sivo', 'merivo'], ['pantа 110', 'hinge'],
    ['aventos hk top', 'aventos'], ['авентос', 'aventos'], ['avеntos', 'aventos'],
    ['матово усилен 18.5 mm', 'spec'], ['склад варна movento 450', 'zero'],
  ]) assert.ok(ids(query).includes(expected), query);
});

test('technical numbers, dimensions and digit-containing codes are strict', () => {
  assert.deepEqual(new Set(ids('movento 500 mm')), new Set(['target', 'metric']));
  assert.deepEqual(ids('movento 450'), ['zero']);
  assert.deepEqual(ids('пантa 110°'), ['hinge']);
  assert.deepEqual(ids('скоба 500x400 мм'), ['rect']);
  assert.deepEqual(ids('скоба 510x400 мм'), []);
  assert.deepEqual(ids('DEMO.002'), []);
  assert.deepEqual(ids('0001235'), []);
  assert.deepEqual(ids('0001234'), ['target']);
});

test('exact code wins, and zero, missing and unspecified prices cannot rank as cheapest', () => {
  for (const sort of ['best', 'low', 'high', 'alpha', 'recent']) {
    assert.equal(ids('15921', {sort})[0], 'target');
  }
  assert.deepEqual(ids('movento', {sort: 'low'}).slice(0, 3), ['other', 'metric', 'target']);
  assert.deepEqual(ids('movento', {sort: 'high'}).slice(0, 3), ['target', 'metric', 'other']);
  assert.deepEqual(ids('movento', {sort: 'recent'}).slice(0, 2), ['other', 'target']);
  assert.equal(articlePrice(products[0], 'gross').amount, 1500);
  assert.equal(articlePrice(products[0], 'net').amount, 1250);
  assert.deepEqual(articlePrice(products[2], 'gross').amount, 0);
  assert.equal(articlePrice({priceCents: 100}, 'net').comparable, false);
  assert.equal(articlePrice({individualNetPriceCents: 200}, 'gross').amount, null);
});

test('combines all facets, rebases counts on other filters and applies the selected tax mode', () => {
  const filters = {catalogId: 'one', manufacturer: 'Blum', supplier: 'Доставчик 1', category: 'Водачи',
    subcategory: 'Пълно изтегляне', kind: 'kit', dimensions: '500 мм', min: 1200, max: 1300};
  assert.deepEqual(ids('movento', {filters, mode: 'net'}), ['target']);
  assert.deepEqual(ids('movento', {filters, mode: 'gross'}), []);
  const result = index.search({query: 'movento', filters: {catalogId: 'one', category: 'Водачи'}});
  assert.equal(result.total, 2);
  assert.deepEqual(result.facets.catalogId.map(({value, count}) => [value, count]), [['two', 2], ['one', 2]]);
  assert.equal(result.facets.dimensions.find(({value}) => value === '500 мм').count, 1);
});

test('clamps pages to valid bounds after a matching set shrinks', () => {
  const result = index.search({query: 'movento', page: 10, pageSize: 2});
  assert.equal(result.page, 2);
  assert.equal(result.ids.length, 1);
  assert.equal(index.search({query: 'movento 111', page: 10}).page, 0);
});

test('indexes the documented runner length on linked MOVENTO kits and keeps model codes exact', () => {
  const product = (id, model, component) => ({
    id, name: 'К МОВЕНТО BLUMOTION ' + model, orderCode: id,
    kind: 'kit', supplier: 'GStroy', manufacturer: 'Blum', components: [{code: component}],
  });
  const matrix = new SearchIndex(projectArticles([
    product('SYN-500', '760H5000B', '760H5000S'),
    product('SYN-450', '760H4500B', '760H4500S'),
    product('SYN-550', '760H5500B', '760H5500S'),
    product('SYN-NOT-LINKED', '760H5000B', '760H4500S'),
    product('SYN-UNLISTED', '760H5100B', '760H5100S'),
  ]), []);
  for (const query of ['movento 500', '500 movento', 'мoвенто 500 мм']) {
    assert.deepEqual(matrix.search({query}).ids, ['SYN-500']);
  }
  assert.deepEqual(matrix.search({query: 'movento 510'}).ids, []);
  assert.deepEqual(matrix.search({query: '760H5500B'}).ids, ['SYN-550']);
});

test('narrows unfinished words and short dimensions without relaxing completed dimensions or codes', () => {
  const values = [
    {id: 'hk', name: 'AVENTOS HK TOP'},
    {id: 'hf1', name: 'AVENTOS HF1'},
    {id: 'hf10', name: 'AVENTOS HF10'},
    {id: 'hf2', name: 'AVENTOS HF2'},
    {id: 'hs', name: 'AVENTOS HS'},
    {id: '500', name: 'MOVENTO 500 мм', code: 'SYN500'},
    {id: '550', name: 'MOVENTO 550 мм', code: 'SYN550'},
  ];
  const sample = new SearchIndex(projectArticles(values), []);
  const search = (query, submitted = false) => sample.search({query, submitted}).ids.sort();
  for (const query of ['aventos h', 'авентос х', 'aventos h top']) {
    assert.ok(search(query).includes('hk'), query);
  }
  for (const query of ['aventos hk t', 'aventos hk to', 'aventos hk top']) {
    assert.deepEqual(search(query), ['hk']);
  }
  assert.deepEqual(search('aventos hf 1'), ['hf1', 'hf10']);
  assert.deepEqual(search('aventos hf 1', true), ['hf1']);
  assert.deepEqual(search('movento 5'), ['500', '550']);
  assert.deepEqual(search('movento 50'), ['500']);
  assert.deepEqual(search('movento 500'), ['500']);
  for (const query of ['movento 50 ', 'movento 50 мм', 'SYN5']) assert.deepEqual(search(query), []);
});

test('indexes the complete description and nested technical text while prioritizing identity fields', () => {
  const values = [
    {id: 'description', name: 'Поставка', description: 'Покритие '.repeat(10000) + ' неръждаем ригел и Орион'},
    {id: 'title', name: 'Панта Орион'},
    {id: 'supplier', name: 'Монтажна плочка', supplier: 'Орион'},
    {id: 'components', name: 'Комплект', components: [{name: 'Телескопична кошница'}],
      technicalCharacteristics: {материал: 'месинг', товар: '30 кг'}},
  ];
  const sample = new SearchIndex(projectArticles(values), []);
  assert.deepEqual(sample.search({query: 'неръждаем ригел'}).ids, ['description']);
  assert.deepEqual(sample.search({query: 'орион'}).ids, ['title', 'supplier', 'description']);
  assert.deepEqual(sample.search({query: 'телескопична месинг 30 кг'}).ids, ['components']);
  assert.deepEqual(sample.search({query: 'телескопична месинг 31 кг'}).ids, []);
});
