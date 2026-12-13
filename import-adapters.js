import {articleFields, articleKey, eurosToCents, normalizeKey, priceFields} from './import-model.js';

const aliases = {
  name: ['name', 'наименование', 'име', 'артикул'],
  code: ['code', 'sku', 'артикулен номер', 'артикулен код'],
  externalId: ['external id', 'външен идентификатор'],
  kind: ['kind', 'тип'],
  components: ['components', 'компоненти'],
  currency: ['currency', 'валута'],
  ...Object.fromEntries(Object.entries(articleFields).map(([field, label]) => [field, [label]])),
  ...Object.fromEntries(Object.entries(priceFields).map(([field, label]) => [field, [label]])),
};
aliases.discount.push('отстъпка');
aliases.individualPriceCents.push('клиентска цена');
aliases.individualNetPriceCents.push('клиентска цена без ДДС');
aliases.individualGrossPriceCents.push('клиентска цена с ДДС');
aliases.priceCents.push('цена', 'price', 'цена eur');
const headerKey = value => normalizeKey(value).replace(/[\s_()%-]+/g, '');
const headers = new Map(Object.entries(aliases).flatMap(([field, names]) =>
  [field.replace(/Cents$/, ''), ...names].map(name => [headerKey(name), field])));

const kindLabels = new Map([
  ['article', 'article'], ['артикул', 'article'], ['kit', 'kit'], ['комплект', 'kit'],
  ['component', 'component'], ['компонент', 'component'],
]);

function cellValue(field, cell) {
  if (cell?.t === 'e') throw new Error('Excel клетката съдържа грешка.');
  if (cell?.f && (cell.v == null || cell.v === '')) throw new Error('Формулата няма записан резултат.');
  if (cell?.v == null || String(cell.v).trim() === '') return undefined;
  const text = String(cell.v).trim();
  if (Object.hasOwn(priceFields, field)) return eurosToCents(cell.v);
  if (['code', 'orderCode', 'barcode', 'externalId'].includes(field)) return String(cell.w ?? cell.v).trim();
  if (field === 'updatedDate' && cell.t === 'n') return cell.w ?? text;
  if (field === 'discount') {
    const percent = cell.t === 'n' && cell.z?.includes('%') ? cell.v * 100 :
      Number(text.replace(/%$/, '').replace(',', '.'));
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new Error('Невалидна отстъпка.');
    return percent;
  }
  if (field === 'kind') {
    const kind = kindLabels.get(normalizeKey(text));
    if (!kind) throw new Error('Непознат тип. Използвай артикул, комплект или компонент.');
    return kind;
  }
  if (field === 'components') {
    return text.split(';').map(entry => {
      const match = /^([^*;]+?)(?:\s*\*\s*(\d+(?:[.,]\d+)?))?$/.exec(entry.trim());
      const quantity = Number((match?.[2] ?? '1').replace(',', '.'));
      if (!match || !match[1].trim() || quantity <= 0 || !Number.isFinite(quantity)) {
        throw new Error('Невалиден компонент. Използвай КОД*брой, разделени с точка и запетая.');
      }
      return {code: match[1].trim(), quantity};
    });
  }
  return text;
}

function readTable(sheet, name) {
  if (!sheet?.['!ref']) return null;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const cell = (r, c) => sheet['!data']?.[r]?.[c] ?? sheet[XLSX.utils.encode_cell({r, c})];
  let header;
  let columns;
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 29); r++) {
    const fields = [];
    for (let c = range.s.c; c <= range.e.c; c++) {
      const field = headers.get(headerKey(cell(r, c)?.v));
      if (field) fields.push({c, field});
    }
    if (fields.some(({field}) => field === 'name')) {
      header = r;
      columns = fields;
      break;
    }
  }
  if (!columns) return null;
  if (new Set(columns.map(({field}) => field)).size !== columns.length) {
    throw new Error('Повтарящи се разпознати колони в лист „' + name + '“.');
  }
  const rows = [];
  const issues = [];
  for (let r = header + 1; r <= range.e.r; r++) {
    const source = name + ' · ред ' + (r + 1);
    const cells = columns.map(({c, field}) => ({field, entry: cell(r, c)}));
    if (!cells.some(({entry}) => entry?.f || (entry?.v != null && String(entry.v).trim() !== ''))) continue;
    const data = {};
    let currentField;
    try {
      for (const {field, entry} of cells) {
        currentField = field;
        const value = cellValue(field, entry);
        if (value !== undefined) data[field] = value;
      }
      if (!data.name) throw new Error('Липсва наименование.');
      if (data.currency && data.currency.toUpperCase() !== 'EUR') throw new Error('Поддържа се само EUR.');
      delete data.currency;
      if (data.components && data.kind !== 'kit') throw new Error('Списък с компоненти се допуска за комплект.');
      rows.push({source, data});
    } catch (error) {
      const label = priceFields[currentField] ?? articleFields[currentField];
      issues.push({source, message: label ? label + ' · ' + error.message : error.message});
    }
  }
  return {name, rows, issues};
}

export const standardAdapter = {
  id: 'standard',
  extract(workbook) {
    const tables = [];
    const hidden = [];
    for (const [index, name] of workbook.SheetNames.entries()) {
      if (workbook.Workbook?.Sheets?.[index]?.Hidden) {
        hidden.push(name);
        continue;
      }
      const table = readTable(workbook.Sheets[name], name);
      if (table) tables.push(table);
    }
    if (!tables.length) throw new Error('Не е намерена видима таблица с колона „Наименование“.');
    return {tables, hidden};
  },
};

export function deduplicate(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = articleKey(row.data);
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  const unique = [];
  const issues = [];
  const externalIds = new Set();
  const repeatedIds = new Set();
  let duplicates = 0;

  for (const group of groups.values()) {
    const [first, ...rest] = group;
    duplicates += rest.length;
    if (rest.some(row => JSON.stringify(row.data) !== JSON.stringify(first.data))) {
      for (const row of group) issues.push({source: row.source, message: 'Противоречиви редове за един и същ артикул.'});
      continue;
    }
    const id = normalizeKey(first.data.externalId);
    if (id && externalIds.has(id)) repeatedIds.add(id);
    if (id) externalIds.add(id);
    unique.push(first);
  }
  return {duplicates, issues, rows: unique.filter(row => {
    if (!repeatedIds.has(normalizeKey(row.data.externalId))) return true;
    issues.push({source: row.source, message: 'Външният идентификатор е използван за повече от един артикул.'});
    return false;
  })};
}
