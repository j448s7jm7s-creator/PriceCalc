import {maxJSONBytes, safeURL, verifyImage} from './portable-safety.js';

export const documentTypes = {catalog: 'Каталог', article: 'Артикул', comparison: 'Сравнение', statistic: 'Статистика'};
export const schemaNames = ['common', ...Object.keys(documentTypes), 'batch'];

let pendingSchemas;
export function loadSchemas() {
  pendingSchemas ??= Promise.all(schemaNames.map(async name => {
    const response = await fetch(new URL('./json/schemas/' + name + '.schema.json', import.meta.url));
    if (!response.ok) throw new Error('JSON схемите са недостъпни.');
    return response.json();
  })).catch(error => {
    pendingSchemas = undefined;
    throw error;
  });
  return pendingSchemas;
}

const types = {
  object: value => value !== null && typeof value === 'object' && !Array.isArray(value),
  array: Array.isArray, string: value => typeof value === 'string',
  integer: Number.isSafeInteger, number: Number.isFinite, boolean: value => typeof value === 'boolean',
  null: value => value === null,
};

function fail(path, reason) {
  throw new Error(path + ' · ' + reason);
}

function check(schema, value, path, source, schemas) {
  if (schema.$ref) {
    const url = new URL(schema.$ref, source);
    const fragment = url.hash.slice(1);
    url.hash = '';
    let referenced = schemas.get(url.href);
    if (fragment) for (const key of fragment.slice(1).split('/')) referenced = referenced[key];
    return check(referenced, value, path, url.href, schemas);
  }
  const alternatives = schema.oneOf ?? schema.anyOf;
  if (alternatives) {
    const key = value?.type ? 'type' : value?.kind ? 'kind' : null;
    const tagged = key && alternatives.find(item => item.properties?.[key]?.const === value[key]);
    if (tagged) return check(tagged, value, path, source, schemas);
    let matched = 0;
    for (const candidate of alternatives) {
      try { check(candidate, value, path, source, schemas); matched++; } catch { /* try the next form */ }
    }
    if (!matched || (schema.oneOf && matched !== 1)) fail(path, 'Стойността не съвпада с разрешените формати.');
    return;
  }
  if (Object.hasOwn(schema, 'const') && !Object.is(value, schema.const)) fail(path, 'Очаква се ' + schema.const + '.');
  if (schema.enum && !schema.enum.includes(value)) fail(path, 'Неподдържана стойност.');
  if (schema.type && !types[schema.type](value)) fail(path, 'Очакван тип ' + schema.type + '.');
  if (typeof value === 'string') {
    const length = schema.maxLength > 100000 ? value.length : [...value].length;
    if (length < schema.minLength || length > schema.maxLength) fail(path, 'Недопустима дължина.');
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) fail(path, 'Невалиден формат.');
    if (schema.format === 'date-time' && (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ||
        !Number.isFinite(Date.parse(value)))) fail(path, 'Невалидна дата и час.');
  }
  if (typeof value === 'number' && (value < schema.minimum || value > schema.maximum || value <= schema.exclusiveMinimum)) {
    fail(path, 'Стойността е извън допустимия диапазон.');
  }
  if (Array.isArray(value) && schema.items) {
    if (value.length < schema.minItems || value.length > schema.maxItems) fail(path, 'Недопустим брой елементи.');
    value.forEach((item, i) => check(schema.items, item, path + '/' + i, source, schemas));
  }
  if (types.object(value) && schema.properties) {
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(value, key)) fail(path + '/' + key, 'Задължително поле.');
    }
    for (const [key, child] of Object.entries(value)) {
      if (Object.hasOwn(schema.properties, key)) check(schema.properties[key], child, path + '/' + key, source, schemas);
      else if (schema.additionalProperties === false) fail(path + '/' + key, 'Непознато поле.');
    }
  }
}

function ensureText(value, path) {
  if (!value.trim()) fail(path, 'Полето не може да е празно.');
}

function uniqueIds(items, path) {
  const ids = new Set();
  for (const [index, item] of items.entries()) {
    if (item.id == null) continue;
    ensureText(item.id, path + '/' + index + '/id');
    if (ids.has(item.id)) fail(path + '/' + index, 'Повтарящ се идентификатор.');
    ids.add(item.id);
  }
}

export function validateBlock(block, path = 'Блок') {
  if (block.type === 'pie' && (block.values.some(point => point.value < 0) || !block.values.some(point => point.value > 0))) {
    fail(path, 'Кръговата диаграма изисква неотрицателни стойности и поне една положителна.');
  }
  if (block.type === 'table' && block.rows.some(row => row.length !== block.columns.length)) {
    fail(path, 'Всеки ред трябва да има толкова клетки, колкото са колоните.');
  }
  if (block.type === 'image') verifyImage(block.image);
  if (block.type === 'link') safeURL(block.url);
}

export async function validateNewBlock(block) {
  const all = await loadSchemas();
  const common = all[0];
  const schemas = new Map(all.map(schema => [schema.$id, schema]));
  check(common.$defs.block, block, 'Блок', common.$id, schemas);
  validateBlock(block);
}

function validateArticle(article, path) {
  ensureText(article.name, path + '/name');
  if (Array.isArray(article.images)) article.images.forEach(verifyImage);
  if (Array.isArray(article.links)) article.links.forEach(safeURL);
}

export function validateExchange(text, all) {
  if (typeof text !== 'string' || text.length > maxJSONBytes || new TextEncoder().encode(text).length > maxJSONBytes) {
    throw new Error('JSON файлът трябва да е до 32 MiB.');
  }
  let parsed;
  try { parsed = JSON.parse(text.replace(/^\uFEFF/, '')); } catch { throw new Error('Невалиден JSON синтаксис.'); }
  const schemas = new Map(all.map(schema => [schema.$id, schema]));
  if (parsed?.type === 'batch') {
    if (parsed.schemaVersion !== 1 || Object.keys(parsed).some(key => !['schemaVersion', 'type', 'data'].includes(key)) ||
        !Array.isArray(parsed.data)) throw new Error('Невалидна или неподдържана обвивка на пакета.');
  }
  const documents = Array.isArray(parsed) ? parsed : parsed?.type === 'batch' ? parsed.data : [parsed];
  if (!documents.length) throw new Error('Пакетът е празен.');
  for (const [index, document] of documents.entries()) {
    const path = 'Документ ' + (index + 1);
    if (document?.schemaVersion !== 1) fail(path, 'Поддържа се schemaVersion 1.');
    if (!Object.hasOwn(documentTypes, document.type)) fail(path, 'Неподдържан тип документ.');
    const schema = all.find(item => item.$id.endsWith('/' + document.type + '.schema.json'));
    check(schema, document, path, schema.$id, schemas);
    const {type, data} = document;
    if (data.id != null) ensureText(data.id, path + '/id');
    if (type === 'article') validateArticle(data, path);
    if (type === 'catalog') {
      ensureText(data.name, path + '/name');
      uniqueIds(data.articles, path + '/articles');
      data.articles.forEach((article, i) => validateArticle(article, path + '/articles/' + i));
    }
    if (type === 'comparison' || type === 'statistic') {
      ensureText(data.title, path + '/title');
      data.folderPath?.forEach(part => ensureText(part, path + '/folderPath'));
      if (data.date) {
        const date = new Date(data.date + 'T00:00:00Z');
        if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== data.date) fail(path + '/date', 'Невалидна дата.');
      }
    }
    if (type === 'comparison') {
      uniqueIds(data.items, path + '/items');
      data.items.forEach((item, i) => ensureText(item.name, path + '/items/' + i + '/name'));
      if (data.baselineId && !data.items.some(item => item.id === data.baselineId)) {
        fail(path + '/baselineId', 'Липсва артикул с този идентификатор.');
      }
    }
    if (type === 'statistic') {
      uniqueIds(data.blocks, path + '/blocks');
      data.blocks.forEach((block, i) => validateBlock(block, path + '/blocks/' + i));
    }
  }
  return documents;
}
