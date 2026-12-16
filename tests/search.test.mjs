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
  assert.deepEqual(ids('0001234'), []);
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
  assert.deepEqual(search('SYN5'), ['500', '550']);
  for (const query of ['movento 50 ', 'movento 50 мм']) assert.deepEqual(search(query), []);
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
  assert.deepEqual(sample.search({query: 'орион'}).ids, ['supplier']);
  assert.deepEqual(sample.search({query: 'телескопична месинг 30 кг'}).ids, ['components']);
  assert.deepEqual(sample.search({query: 'телескопична месинг 31 кг'}).ids, []);
});

const refinement = new SearchIndex(projectArticles([
  {id: 'blum', name: 'Водач Blum', manufacturer: 'Blum', supplier: 'GStroy',
    category: 'Водачи за чекмеджета', code: 'BL-5000-AB', description: 'Плавно затваряне. Дължина 50 cm.',
    listGrossPriceCents: 1600, quoteDiscountBps: 1000, unit: 'комплект'},
  {id: 'conti', name: 'Водач с плавно затваряне', brand: 'D’conti', supplier: 'Балкан Юг',
    family: 'Мебелен обков', specifications: 'Товароносимост 30 кг', description: 'Дължина: 500. Усилен канал.',
    listGrossPriceCents: 1200, unit: 'бр.'},
  {id: 'conti550', name: 'Водач 550 мм', manufacturer: 'Dconti', supplier: 'Balkan Jug',
    category: 'Водачи', listGrossPriceCents: 900},
  {id: 'salex', name: 'Водач 500 мм', manufacturer: 'Blum', supplier: 'Salex', category: 'Водачи',
    listGrossPriceCents: 1150, unit: 'бр.'},
  {id: 'wrong-size', name: 'Водач 500-AR', code: 'AR-500', supplier: 'GStroy',
    description: 'Каталожна цена 500 евро. Код 500. Марка Blum.', listGrossPriceCents: 50000},
  {id: 'mechanism', name: 'Механизъм за бутилки', category: 'Механизми',
    description: 'Съдържа водач 500 мм. Доставчик Балкан Юг; съвместим с Blum.', supplier: 'Друг'},
  {id: 'profile', name: 'Алуминиев профил за врата', category: 'Профили', unit: 'м', listGrossPriceCents: 260},
  {id: 'hinge', name: 'Панта за алуминиев профил', category: 'Панти', manufacturer: 'Блум',
    supplier: 'Балкан Юг', listGrossPriceCents: 199, barcode: '987654321', externalId: 'nomenclature:0931'},
  {id: 'cheap', name: 'Черна дръжка', category: 'Дръжки', listGrossPriceCents: 180, unit: 'бр.'},
  {id: 'gold', name: 'Златна дръжка', category: 'Дръжки', listGrossPriceCents: 240, unit: 'бр.'},
  {id: 'metre', name: 'Черна дръжка профилна', category: 'Дръжки', listGrossPriceCents: 270, unit: 'м'},
  {id: 'unpriced', name: 'Черна дръжка', category: 'Дръжки'},
  {id: 'fallback', name: 'Амортисьор', description: 'Неръждаем цилиндър' , manufacturer: 'Blum', supplier: 'GStroy'},
  {id: 'ambiguous', name: 'Контра', manufacturer: 'Гама'},
  {id: 'ambiguous-supplier', name: 'Резе', supplier: 'Гама'},
  {id: 'ambiguous-text', name: 'Пластина Гама'},
]), []);
const refined = (query, options) => refinement.search({query, submitted: true, ...options});

test('enforces structured supplier, maker, aliases, product type and confirmed dimensions simultaneously', () => {
  const cases = [
    ['blum водач', ['blum', 'salex']], ['балкан панти', ['hinge']],
    ['blum водач gstroi', ['blum']], ['blum водач gtroy', ['blum']],
    ['гстрой блум vodaч', ['blum']], ['балкан юг водач d’conti', ['conti', 'conti550']],
    ['balkan jug vodaч Dconti 500', ['conti']], ['балкан юг водач d’conti 500', ['conti']],
    ['ал профил', ['profile']], ['водач 50mm', []], ['водач усилен канал', ['conti']],
  ];
  for (const [query, expected] of cases) assert.deepEqual(new Set(refined(query).ids), new Set(expected), query);
  for (const size of ['500', '500mm', '500 mm', '500 мм']) {
    assert.deepEqual(new Set(refined('водач ' + size).ids), new Set(['blum', 'conti', 'salex']));
  }
  const filters = {supplier: 'Salex'};
  assert.deepEqual(refined('blum водач gstroi', {filters}).ids, []);
  assert.deepEqual(refined('blum водач', {filters}).ids, ['salex']);
  assert.deepEqual(refined('гама').ids.sort(), ['ambiguous', 'ambiguous-supplier', 'ambiguous-text']);
});

test('prioritizes only matching favorites in relevance and respects price order', () => {
  const starred = ['blum', 'mechanism', 'wrong-size', 'hinge'];
  assert.equal(refined('водач 500', {starred}).ids[0], 'blum');
  assert.deepEqual(refined('водач 500', {starred, sort: 'low'}).ids, ['salex', 'conti', 'blum']);
  assert.equal(refined('blum водач', {starred}).ids[0], 'blum');
  assert.deepEqual(refined('балкан панти', {starred}).ids, ['hinge']);
  assert.deepEqual(refined('ал профил', {starred}).ids, ['profile']);
});

test('supports natural EUR ranges on final gross prices and respects explicit units and manual bounds', () => {
  for (const query of ['дръжка от 2 до 3 евро', 'дръжка 2-3€']) {
    assert.deepEqual(new Set(refined(query).ids), new Set(['gold', 'metre']), query);
  }
  assert.deepEqual(new Set(refined('дръжка до 3 евро').ids), new Set(['cheap', 'gold', 'metre']));
  assert.deepEqual(new Set(refined('черна дръжка до 5€').ids), new Set(['cheap', 'metre']));
  assert.deepEqual(new Set(refined('водач 500 до 15€', {mode: 'net'}).ids), new Set(['blum', 'conti', 'salex']));
  assert.deepEqual(refined('панта blum до 2€').ids, ['hinge']);
  assert.deepEqual(refined('дръжка до 3€ / м').ids, ['metre']);
  assert.deepEqual(refined('дръжка до 3€', {filters: {min: 250}}).ids, ['metre']);
});

test('applies exclusions and labels approximation without admitting unrelated or excluded records', () => {
  assert.deepEqual(new Set(refined('blum -водач').ids), new Set(['hinge', 'fallback']));
  assert.deepEqual(refined('blum -водач -панта').ids, ['fallback']);
  assert.deepEqual(new Set(refined('дръжка -златна').ids), new Set(['cheap', 'metre', 'unpriced']));
  assert.deepEqual(new Set(refined('водач 500 -Салекс', {starred: ['salex']}).ids), new Set(['blum', 'conti']));
  const fuzzy = refined('blum gstroi нерждаем цилиндър');
  assert.equal(fuzzy.approximate, true);
  assert.deepEqual(fuzzy.ids, ['fallback']);
  assert.deepEqual(refined('blum gstroi нерждаем цилиндър -амортисьор').ids, []);
});

test('finds intentional code prefixes and ignores barcodes and nomenclature identifiers', () => {
  assert.deepEqual(refined('BL-5000-AB').ids, ['blum']);
  assert.deepEqual(refined('BL-5000').ids, ['blum']);
  assert.deepEqual(refined('код: BL-5').ids, ['blum']);
  assert.deepEqual(refined('blum BL-5000').ids, ['blum']);
  assert.deepEqual(refined('987654321').ids, []);
  assert.deepEqual(refined('nomenclature:0931').ids, []);
  assert.deepEqual(refined('водач 500').ids.includes('wrong-size'), false);
});
