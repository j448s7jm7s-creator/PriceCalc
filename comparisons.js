import {articlePrice, withStorefrontVAT} from './search-prices.js';

export const comparisonSchemaVersion = 1;
export const comparisonSorts = {manual: 'Ръчно', low: 'Най-евтин първо', high: 'Най-скъп първо', alpha: 'Азбучно'};
export const vatLabels = {gross: 'С ДДС', net: 'Без ДДС'};
const dates = new Intl.DateTimeFormat('sv-SE', {year: 'numeric', month: '2-digit', day: '2-digit'});
const collator = new Intl.Collator('bg', {sensitivity: 'base', numeric: true});

function catalogPrices(article) {
  article = withStorefrontVAT(article);
  function priceFor(mode) {
    const {amount} = articlePrice({...article, priceCents: null, individualPriceCents: null, listPriceCents: null}, mode);
    return amount ?? null;
  }
  return {
    gross: priceFor('gross'), net: priceFor('net'),
    unspecified: article.individualPriceCents ?? article.priceCents ?? article.listPriceCents ?? null,
  };
}

export function comparisonDate() {
  return dates.format(new Date());
}

export function newComparison(title, {folderId = null, mode = 'gross', items = []} = {}) {
  const now = new Date();
  return {
    id: crypto.randomUUID(), schemaVersion: comparisonSchemaVersion, currency: 'EUR',
    title, subtitle: '', date: dates.format(now), source: '', notes: '', folderId, tags: [],
    createdAt: now.toISOString(), updatedAt: now.toISOString(),
    mode, sort: 'manual', measure: 'unit', baselineId: null,
    visible: {totals: false, differences: false, spread: false}, items,
  };
}

export function comparisonItem({name = '', prices = {}, quantityMilli = 1000, note = '', product = null} = {}) {
  const price = {gross: prices.gross ?? null, net: prices.net ?? null, unspecified: prices.unspecified ?? null};
  return {
    id: crypto.randomUUID(), name, prices: price, quantityMilli, note,
    product, original: {name, prices: {...price}, capturedAt: new Date().toISOString()},
  };
}

export function snapshotArticle(article) {
  return comparisonItem({
    name: article.name, prices: catalogPrices(article),
    product: {articleId: article.id, catalogId: article.catalogId, manufacturer: article.manufacturer ?? '',
      supplier: article.supplier ?? '', orderCode: article.orderCode ?? '', code: article.code ?? ''},
  });
}

export function appendCatalogItems(comparison, snapshots) {
  const known = new Set(comparison.items.map(item => item.product?.articleId).filter(Boolean));
  const added = snapshots.filter(item => {
    const id = item.product?.articleId;
    if (!id) return true;
    if (known.has(id)) return false;
    known.add(id);
    return true;
  });
  return {comparison: {...comparison, items: comparison.items.concat(added)}, added: added.length};
}

export function copyComparison(document) {
  const ids = new Map(document.items.map(item => [item.id, crypto.randomUUID()]));
  const copy = newComparison(document.title + ' — копие', {folderId: document.folderId, mode: document.mode});
  return {
    ...document, id: copy.id, title: copy.title, createdAt: copy.createdAt, updatedAt: copy.updatedAt,
    baselineId: ids.get(document.baselineId) ?? null,
    items: document.items.map(item => ({...item, id: ids.get(item.id)})),
  };
}

export function reorderItems(items, id, step) {
  const from = items.findIndex(item => item.id === id);
  const to = from + step;
  if (from < 0 || ![-1, 1].includes(step) || to < 0 || to >= items.length) return items;
  const next = [...items];
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

export function parseQuantity(input) {
  const text = input.trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,3})?$/.test(text)) throw new Error('Въведи положително количество с до три десетични знака.');
  const quantityMilli = Math.round(Number(text) * 1000);
  if (!Number.isSafeInteger(quantityMilli) || quantityMilli <= 0) throw new Error('Невалидно количество.');
  return quantityMilli;
}

export function totalPrice(unit, quantityMilli) {
  if (unit == null || !Number.isSafeInteger(unit) || unit < 0 ||
      !Number.isSafeInteger(quantityMilli) || quantityMilli <= 0) return null;
  const result = (BigInt(unit) * BigInt(quantityMilli) + 500n) / 1000n;
  return result <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(result) : null;
}

function difference(amount, reference) {
  if (amount == null || reference == null) return null;
  const cents = amount - reference;
  return {cents, percent: reference === 0 ? null : cents / reference * 100};
}

export function comparisonChart(document) {
  const rows = document.items.map(item => {
    const unit = item.prices[document.mode] ?? null;
    const total = totalPrice(unit, item.quantityMilli);
    const amount = document.measure === 'total' ? total : unit;
    const opposite = document.mode === 'gross' ? 'net' : 'gross';
    const alternative = item.prices[opposite] != null ? {amount: item.prices[opposite], label: opposite === 'net' ? 'Само без ДДС' : 'Само с ДДС'} :
      item.prices.unspecified != null ? {amount: item.prices.unspecified, label: 'Неуточнен ДДС'} : null;
    return {item, unit, total, amount, alternative};
  });

  // Preserve explicit zero prices while keeping them out of automatic lowest-price baselines.
  let lowest = null;
  let highest = null;
  for (const {amount} of rows) {
    if (amount > 0) {
      lowest = lowest == null ? amount : Math.min(lowest, amount);
      highest = highest == null ? amount : Math.max(highest, amount);
    }
  }
  const baseline = document.baselineId ? rows.find(row => row.item.id === document.baselineId)?.amount ?? null : lowest;
  for (const row of rows) {
    row.ratio = highest == null || row.amount == null ? 0 : row.amount / highest;
    row.difference = difference(row.amount, baseline);
  }
  if (document.sort === 'alpha') rows.sort((a, b) => collator.compare(a.item.name, b.item.name));
  if (document.sort === 'low' || document.sort === 'high') {
    rows.sort((a, b) => {
      const aPriced = a.amount > 0;
      const bPriced = b.amount > 0;
      if (aPriced !== bPriced) return Number(bPriced) - Number(aPriced);
      if (!aPriced) return Number(b.amount === 0) - Number(a.amount === 0);
      return document.sort === 'low' ? a.amount - b.amount : b.amount - a.amount;
    });
  }
  return {rows, baseline, spread: difference(highest, lowest)};
}
