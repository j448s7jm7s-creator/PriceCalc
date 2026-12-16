import {databaseVersion, transact} from './db.js';
import {maxBackupBytes, readBackupZip, writeBackupZip} from './backup-zip.js';
import {validDiscount} from './search-prices.js';
import {safeURL, verifyImage} from './portable-safety.js';
import {validateNewBlock} from './portable-validator.js';

export const backupStores = [
  'settings', 'catalogs', 'articles', 'comparisons', 'comparisonFolders', 'statistics', 'statisticFolders', 'priceHistory',
];
const format = 'pricecalc-backup';
const formatVersion = 1;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', {fatal: true});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && value.trim().length > 0;
const prices = value => object(value) && Object.values(value).every(amount =>
  amount == null || (Number.isSafeInteger(amount) && amount >= 0));

function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

export function readBackupStores() {
  return transact(backupStores, 'readonly', transaction => {
    const requests = backupStores.map(store => [store, transaction.objectStore(store).getAll()]);
    return () => Object.fromEntries(requests.map(([store, request]) => [store, request.result]));
  });
}

function folderIds(folders) {
  const parents = new Map(folders.map(folder => [folder.id, folder.parentId]));
  const checked = new Set([null, undefined]);
  for (const folder of folders) {
    requireValid(id(folder.name), 'Невалидно име на папка в резервното копие.');
    const trail = new Set();
    let current = folder.id;
    while (!checked.has(current)) {
      requireValid(parents.has(current) && !trail.has(current), 'Невалидна йерархия на папките в резервното копие.');
      trail.add(current);
      current = parents.get(current);
    }
    for (const key of trail) checked.add(key);
  }
  return checked;
}

function uniqueItems(items, text) {
  requireValid(Array.isArray(items), text);
  const keys = new Set();
  for (const item of items) {
    requireValid(object(item) && id(item.id) && !keys.has(item.id), text);
    keys.add(item.id);
  }
  return keys;
}

async function validateRecords(data) {
  requireValid(object(data) && Object.keys(data).length === backupStores.length, 'Непълен набор от данни в резервното копие.');
  for (const store of backupStores) {
    const key = store === 'settings' ? 'key' : 'id';
    const records = data[store];
    requireValid(Array.isArray(records), 'Липсва хранилище ' + store + '.');
    const seen = new Set();
    for (const record of records) {
      const current = record?.[key];
      const valid = store === 'priceHistory' ? Number.isSafeInteger(current) && current > 0 : id(current);
      requireValid(object(record) && valid && !seen.has(current), 'Невалиден или повторен запис в ' + store + '.');
      seen.add(current);
    }
  }

  for (const {key, value} of data.settings) {
    if (key === 'theme') requireValid(['system', 'light', 'dark'].includes(value), 'Невалидна настройка на темата.');
    if (key === 'priceMode') requireValid(['net', 'gross'].includes(value), 'Невалиден режим на цените.');
    if (key === 'recentSearches') requireValid(Array.isArray(value) && value.every(text => typeof text === 'string'),
      'Невалидни последни търсения.');
    if (key === 'supplierSites') {
      requireValid(Array.isArray(value) && value.every(site => typeof site?.name === 'string' &&
        site.name.trim().length > 0 && site.name.length <= 100), 'Невалидни сайтове на доставчици.');
      value.forEach(site => safeURL(site.url));
    }
  }

  const catalogs = new Set();
  for (const catalog of data.catalogs) {
    requireValid(id(catalog.name), 'Каталог без име в резервното копие.');
    requireValid(catalog.quoteDiscountBps == null || validDiscount(catalog.quoteDiscountBps), 'Невалидна каталожна отстъпка.');
    requireValid(catalog.inactive == null || typeof catalog.inactive === 'boolean', 'Невалиден статус на каталог.');
    catalogs.add(catalog.id);
  }

  const importKeys = new Set();
  for (const article of data.articles) {
    requireValid(id(article.name) && catalogs.has(article.catalogId), 'Артикул без име или каталог в резервното копие.');
    requireValid(article.quoteDiscountBps == null || validDiscount(article.quoteDiscountBps), 'Невалидна отстъпка на артикул.');
    if (article.importKey != null) {
      const key = JSON.stringify([article.catalogId, article.importKey]);
      requireValid(id(article.importKey) && !importKeys.has(key), 'Повторен каталожен ключ в резервното копие.');
      importKeys.add(key);
    }
    if (Array.isArray(article.images)) article.images.forEach(verifyImage);
    requireValid(article.favorite == null || typeof article.favorite === 'boolean', 'Невалидна отметка за любим артикул.');
    if (Array.isArray(article.links)) article.links.forEach(safeURL);
  }

  const compareFolders = folderIds(data.comparisonFolders);
  for (const document of data.comparisons) {
    requireValid(document.schemaVersion === 1 && id(document.title) && compareFolders.has(document.folderId) &&
      Array.isArray(document.tags) && object(document.visible) && ['gross', 'net'].includes(document.mode),
      'Невалидно сравнение в резервното копие.');
    const ids = uniqueItems(document.items, 'Невалиден или повторен ред в сравнение.');
    requireValid(!document.baselineId || ids.has(document.baselineId), 'Липсва базовият артикул в сравнение.');
    for (const item of document.items) {
      requireValid(id(item.name) && Number.isSafeInteger(item.quantityMilli) && item.quantityMilli > 0 && prices(item.prices),
        'Невалидни цени или количество в сравнение.');
    }
  }

  const statisticFolders = folderIds(data.statisticFolders);
  for (const document of data.statistics) {
    requireValid(document.schemaVersion === 1 && id(document.title) && statisticFolders.has(document.folderId) &&
      Array.isArray(document.tags), 'Невалидна статистика в резервното копие.');
    uniqueItems(document.blocks, 'Невалиден или повторен блок в статистика.');
    for (const block of document.blocks) await validateNewBlock(block);
  }
}

async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) throw new Error('Проверката SHA-256 изисква HTTPS или localhost.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

const countRecords = records => Object.fromEntries(backupStores.map(store => [store, records[store].length]));

export async function encodeBackup(records) {
  await validateRecords(records);
  const data = encoder.encode(JSON.stringify(records));
  if (data.length >= maxBackupBytes) throw new Error('Резервното копие надхвърля 128 MiB.');
  const manifest = {
    format, formatVersion, databaseVersion, createdAt: new Date().toISOString(),
    algorithm: 'SHA-256', sha256: await sha256(data), dataBytes: data.length, counts: countRecords(records),
  };
  return writeBackupZip({'manifest.json': encoder.encode(JSON.stringify(manifest)), 'data.json': data});
}

export async function inspectBackup(bytes) {
  const archive = readBackupZip(bytes);
  const data = archive['data.json'];
  const header = archive['manifest.json'];
  requireValid(header.length <= 16384, 'Невалиден манифест на резервното копие.');
  const manifest = JSON.parse(decoder.decode(header));
  requireValid(object(manifest) && manifest.format === format && manifest.formatVersion === formatVersion &&
    manifest.databaseVersion === databaseVersion && Number.isFinite(Date.parse(manifest.createdAt)),
    'Неподдържана версия на резервното копие.');
  requireValid(manifest.algorithm === 'SHA-256' && manifest.dataBytes === data.length &&
    manifest.sha256 === await sha256(data), 'Проверката SHA-256 е неуспешна. Данните са променени.');
  const records = JSON.parse(decoder.decode(data));
  await validateRecords(records);
  const counts = countRecords(records);
  requireValid(object(manifest.counts) && backupStores.every(store => manifest.counts[store] === counts[store]),
    'Броят записи не съвпада с манифеста.');
  return {createdAt: manifest.createdAt, counts, records};
}

export function replaceBackupStores(records) {
  return transact(backupStores, 'readwrite', transaction => {
    for (const store of backupStores) {
      const target = transaction.objectStore(store);
      target.clear();
      for (const item of records[store]) target.add(item);
    }
    return () => undefined;
  });
}
