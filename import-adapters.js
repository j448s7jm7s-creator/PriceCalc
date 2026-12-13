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
Object.assign(aliases, {
  piecePrice: ['цена на брой', 'цена за брой'],
  pieceGross: ['цена на брой с ддс', 'цена за брой с ддс'],
});
aliases.listPriceCents.push('редовна цена');
aliases.individualPriceCents.push('цена след отстъпка');
export const mappingFields = {name: 'Наименование', code: 'Артикулен номер', externalId: 'Външен идентификатор',
  kind: 'Тип', components: 'Компоненти', currency: 'Валута', ...articleFields, ...priceFields,
  listPriceCents: 'Редовна цена', individualPriceCents: 'Цена след отстъпка',
  piecePrice: 'Цена на брой', pieceGross: 'Цена на брой с ДДС'};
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
  if (Object.hasOwn(priceFields, field) || field === 'piecePrice' || field === 'pieceGross') return eurosToCents(cell.v);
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

function priceDestination(field) {
  return field === 'pieceGross' ? 'grossPriceCents' : field === 'piecePrice' ? 'priceCents' : field;
}

export function describeColumns(sheet, headerRow) {
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const cell = (r, c) => sheet['!data']?.[r]?.[c] ?? sheet[XLSX.utils.encode_cell({r, c})];
  if (headerRow == null) {
    headerRow = range.s.r + 1;
    outer: for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 29); r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        if (headers.get(headerKey(cell(r, c)?.v)) === 'name') {
          headerRow = r + 1;
          break outer;
        }
      }
    }
  }
  if (!Number.isInteger(headerRow) || headerRow < 1 || headerRow > range.e.r + 1) {
    throw new Error('Невалиден ред на заглавията.');
  }
  const columns = [];
  let meter;
  let piece;
  const used = new Set();
  for (let c = range.s.c; c <= range.e.c; c++) {
    const label = String(cell(headerRow - 1, c)?.v ?? '').trim();
    const key = headerKey(label);
    const candidate = headers.get(key);
    const destination = priceDestination(candidate);
    const column = {index: c, letter: XLSX.utils.encode_col(c), label,
      field: candidate && !used.has(destination) ? candidate : ''};
    if (column.field) used.add(destination);
    if (key === 'ценанаметърсддс') meter = column;
    if (candidate === 'piecePrice') piece = column;
    columns.push(column);
  }
  // Salex's whole-piece price inherits VAT from the per-metre value it multiplies.
  if (meter && piece?.field && !used.has('grossPriceCents')) {
    const formula = new RegExp('^\\$?' + meter.letter + '\\$?(\\d+)\\*[0-9.]+$', 'i');
    let populated = 0;
    let matches = true;
    for (let r = headerRow; r <= range.e.r; r++) {
      const entry = cell(r, piece.index);
      if (entry?.v == null && !entry?.f) continue;
      populated++;
      if (Number(formula.exec(entry.f ?? '')?.[1]) !== r + 1) matches = false;
    }
    if (populated && matches) piece.field = 'pieceGross';
  }
  return {headerRow, lastRow: range.e.r + 1, columns};
}

export function readTable(sheet, name, mapping) {
  if (!sheet?.['!ref']) return null;
  const range = XLSX.utils.decode_range(sheet['!ref']);
  const cell = (r, c) => sheet['!data']?.[r]?.[c] ?? sheet[XLSX.utils.encode_cell({r, c})];
  const layout = describeColumns(sheet, mapping?.headerRow);
  const header = layout.headerRow - 1;
  const columns = layout.columns.map(({index, field}) => ({c: index,
    field: mapping ? mapping.fields[index] : field})).filter(({field}) => Object.hasOwn(mappingFields, field));
  if (!columns.some(({field}) => field === 'name')) {
    if (!mapping) return null;
    throw new Error('Посочи колоната с наименованията.');
  }
  const destinations = columns.map(({field}) => priceDestination(field));
  if (new Set(destinations).size !== destinations.length) throw new Error('Всяко поле трябва да идва от една колона.');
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
        if (value !== undefined) data[priceDestination(field)] = value;
      }
      if (!data.name) throw new Error('Липсва наименование.');
      if (data.currency && data.currency.toUpperCase() !== 'EUR') throw new Error('Поддържа се само EUR.');
      delete data.currency;
      if (!data.unit && columns.some(({field}) => field === 'piecePrice' || field === 'pieceGross')) data.unit = 'бр.';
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
