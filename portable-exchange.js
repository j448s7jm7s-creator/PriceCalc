import {transact} from './db.js';
import {articleKey, normalizeKey} from './import-model.js';
import {newComparison, comparisonItem} from './comparisons.js';
import {newStatistic} from './statistics.js';

const names = ['catalogs', 'articles', 'comparisons', 'comparisonFolders', 'statistics', 'statisticFolders'];
const documentStore = {catalog: 'catalogs', article: 'articles', comparison: 'comparisons', statistic: 'statistics'};
const order = {catalog: 0, article: 1, comparison: 2, statistic: 3};
const metadata = ['id', 'title', 'subtitle', 'date', 'source', 'notes', 'tags'];
const keysOf = article => [article.code, article.orderCode, article.barcode].filter(Boolean).map(normalizeKey);
const selectFields = (value, fields) => Object.fromEntries(fields.filter(key => value[key] !== undefined).map(key => [key, value[key]]));

function read(transaction, stores, receive) {
  const values = {};
  let remaining = stores.length;
  for (const store of stores) {
    const request = transaction.objectStore(store).getAll();
    request.onsuccess = () => {
      values[store] = request.result;
      if (--remaining === 0) receive(values);
    };
  }
}

export function readExchange() {
  return transact(names, 'readonly', transaction => {
    let output;
    read(transaction, names, records => { output = records; });
    return () => output;
  });
}

function same(value, other) {
  return typeof value === 'string' && typeof other === 'string' && normalizeKey(value) === normalizeKey(other);
}

function docMatch(record, data, field) {
  return data.id ? record.id === data.id || record.exchangeId === data.id : same(record[field], data[field]);
}

function existingRecord(items, data, field) {
  return items.find(item => data.id && item.id === data.id) ??
    items.find(item => docMatch(item, data, field));
}

function articleMatcher(items) {
  const local = new Map(items.map(item => [item.id, item]));
  const imported = new Map();
  const external = new Map();
  const codes = new Map();
  const indexUnique = (index, key, item) => index.set(key, index.has(key) ? null : item);
  for (const item of items) {
    if (item.exchangeId && !imported.has(item.exchangeId)) imported.set(item.exchangeId, item);
    if (item.externalId) indexUnique(external, normalizeKey(item.externalId), item);
    indexUnique(codes, articleKey(item), item);
  }
  return data => local.get(data.id) ?? imported.get(data.id) ??
    (data.externalId ? external.get(normalizeKey(data.externalId)) : codes.get(articleKey(data))) ?? null;
}

function compareLink(items, hint) {
  if (!hint) return null;
  const direct = items.find(article => article.id === hint.articleId);
  if (direct) return direct;
  const remote = items.filter(article => article.exchangeId && article.exchangeId === hint.articleId);
  if (remote.length === 1) return remote[0];
  const codes = keysOf(hint);
  if (!codes.length) return null;
  const targetCatalog = items.some(article => article.catalogId === hint.catalogId) ? hint.catalogId : null;
  const candidates = items.filter(article => (!targetCatalog || article.catalogId === targetCatalog) &&
    (!hint.manufacturer || same(hint.manufacturer, article.manufacturer)) &&
    (!hint.supplier || same(hint.supplier, article.supplier)) &&
    keysOf(article).some(code => codes.includes(code)));
  return candidates.length === 1 ? candidates[0] : null;
}

export function inspectExchange(documents, data, options = {}) {
  return documents.map(({type, data: content}, index) => {
    const choice = options[index] ?? {};
    const items = data[documentStore[type]];
    let existing;
    let catalog;
    if (type === 'article') {
      catalog = choice.catalogId ? data.catalogs.find(item => item.id === choice.catalogId) :
        data.catalogs.find(item => content.catalogId && (item.id === content.catalogId || item.exchangeId === content.catalogId)) ??
        data.catalogs.find(item => same(item.name, content.catalogName || 'Импортирани артикули'));
      if (catalog) existing = articleMatcher(items.filter(item => item.catalogId === catalog.id))(content);
    } else {
      existing = existingRecord(items, content, type === 'catalog' ? 'name' : 'title');
    }
    const suggestions = type === 'comparison' ? content.items.flatMap((item, row) => {
      const match = compareLink(data.articles, item.product);
      return match ? [{row, id: match.id, name: match.name, code: match.orderCode || match.code || ''}] : [];
    }) : [];
    const size = content.articles?.length ?? content.items?.length ?? content.blocks?.length ?? 1;
    return {index, type, title: content.name ?? content.title, size, existing, catalog, suggestions};
  });
}

export function exchangeFingerprint(preview) {
  return JSON.stringify(preview.map(({existing, catalog, suggestions}) => [
    existing?.id, existing?.revision ?? existing?.updatedAt, catalog?.id,
    suggestions.map(item => [item.row, item.id]),
  ]));
}

function portableFolder(folders, id) {
  const trail = [];
  const seen = new Set();
  while (id && !seen.has(id)) {
    const folder = folders.find(item => item.id === id);
    if (!folder) break;
    seen.add(id);
    trail.unshift(folder.name);
    id = folder.parentId;
  }
  return trail;
}

export function makeExport({type, record, articles, folders, catalog}, schemas) {
  let data;
  const articleProperties = Object.keys(schemas[0].$defs.article.properties).filter(key => key !== 'catalogId' && key !== 'catalogName');
  const printableArticle = article => selectFields(article, articleProperties);
  if (type === 'article') {
    data = {...printableArticle(record), ...(catalog ? {catalogId: catalog.id, catalogName: catalog.name} : {})};
  } else if (type === 'catalog') {
    data = {id: record.id, name: record.name, articles: articles.map(printableArticle)};
  } else {
    data = {...selectFields(record, metadata), folderPath: portableFolder(folders, record.folderId)};
    if (!data.date) delete data.date;
    if (type === 'statistic') data.blocks = record.blocks;
    else {
      Object.assign(data, selectFields(record, ['currency', 'mode', 'sort', 'measure', 'baselineId', 'visible']));
      data.items = record.items.map(item => {
        const {product} = item;
        let reference = null;
        if (product) {
          reference = selectFields(product, ['articleId', 'catalogId', 'manufacturer', 'supplier', 'code', 'orderCode', 'barcode']);
          if (!reference.articleId && product.referenceArticleId) reference.articleId = product.referenceArticleId;
        }
        return {...selectFields(item, ['id', 'name', 'prices', 'quantityMilli', 'note', 'original']), product: reference};
      });
    }
  }
  return {schemaVersion: 1, type, data};
}

function normalizeComparison(content, document, links, suggestions) {
  const fields = selectFields(content, [...metadata.filter(key => key !== 'id'), 'currency', 'mode', 'sort', 'measure', 'baselineId']);
  const items = content.items.map((row, i) => {
    const item = comparisonItem({name: row.name, prices: row.prices, quantityMilli: row.quantityMilli, note: row.note});
    const {articleId, ...product} = row.product ?? {};
    const suggestion = links?.includes(i) && suggestions.find(item => item.row === i);
    return {
      ...item, id: row.id ?? item.id,
      original: row.original ?? item.original,
      product: row.product ? {...product, ...(articleId ? {referenceArticleId: articleId} : {}),
        ...(suggestion ? {articleId: suggestion.id} : {})} : null,
    };
  });
  return {...document, ...fields, items, visible: {...document.visible, ...content.visible}};
}

function stageExchange(documents, records, options, report) {
  const now = new Date().toISOString();
  const writes = Object.fromEntries(names.map(name => [name, []]));
  const byStore = Object.fromEntries(names.map(name => [name, new Map(records[name].map(item => [item.id, item]))]));
  const planned = [];
  function put(store, record) {
    writes[store].push(record);
    byStore[store]?.set(record.id, record);
    return record;
  }
  function renamed(title, duplicate) {
    return duplicate ? title + ' — копие' : title;
  }
  function getFolder(store, content, choice, existing) {
    const folders = byStore[store];
    if (choice.folderId !== undefined) {
      if (choice.folderId && !folders.has(choice.folderId)) throw new Error('Избраната папка вече не съществува.');
      return choice.folderId || null;
    }
    if (content.folderPath === undefined) return existing?.folderId ?? null;
    let parentId = null;
    for (const name of content.folderPath) {
      const existing = [...folders.values()].find(item => item.parentId === parentId && item.name === name);
      parentId = existing?.id ?? put(store, {id: crypto.randomUUID(), name, parentId}).id;
    }
    return parentId;
  }
  function writeArticle(article, catalogId, existing, duplicate = false) {
    const {id: portableId, catalogId: ignoredId, catalogName: ignoredName, ...fields} = article;
    const updated = put('articles', {
      ...existing, ...fields, id: existing?.id ?? crypto.randomUUID(), catalogId,
      exchangeId: existing?.exchangeId ?? (!duplicate ? portableId : undefined),
      createdAt: existing?.createdAt ?? now, updatedAt: now, pricesUpdatedAt: now, revision: crypto.randomUUID(),
    });
    return updated;
  }
  const visit = documents.map((document, index) => ({...document, index}))
    .sort((a, b) => order[a.type] - order[b.type]);
  for (const {type, data: content, index} of visit) {
    const choice = options[index] ?? {};
    const inspected = report[index];
    const existing = choice.action === 'update' ? inspected.existing : null;
    const duplicate = Boolean(inspected.existing && !existing);
    let result;
    if (type === 'catalog') {
      result = put('catalogs', {
        ...existing, id: existing?.id ?? crypto.randomUUID(), name: choice.preserveNames && existing ? existing.name : renamed(content.name, duplicate),
        exchangeId: existing?.exchangeId ?? (!duplicate ? content.id : undefined),
        createdAt: existing?.createdAt ?? now, updatedAt: now, pricesUpdatedAt: now,
      });
      const match = articleMatcher(records.articles.filter(item => item.catalogId === result.id));
      const matched = new Set();
      for (const article of content.articles) {
        const found = match(article);
        if (found && matched.has(found.id)) throw new Error('Няколко JSON реда сочат към един и същ артикул.');
        if (found) matched.add(found.id);
        writeArticle(choice.preserveNames && found ? {...article, name: found.name} : article, result.id, found);
      }
    } else if (type === 'article') {
      let catalog = choice.catalogId ? byStore.catalogs.get(choice.catalogId) : inspected.catalog ??
        [...byStore.catalogs.values()].find(item => content.catalogId &&
          (item.id === content.catalogId || item.exchangeId === content.catalogId)) ??
        [...byStore.catalogs.values()].find(item => same(item.name, content.catalogName || 'Импортирани артикули'));
      if (choice.catalogId && !catalog) throw new Error('Избраният каталог вече не съществува.');
      if (!catalog) catalog = put('catalogs', {id: crypto.randomUUID(), name: content.catalogName || 'Импортирани артикули',
        exchangeId: content.catalogId, createdAt: now, updatedAt: now});
      if (catalog.pricesUpdatedAt !== now) put('catalogs', {...catalog, pricesUpdatedAt: now});
      result = writeArticle(content, catalog.id, existing, duplicate);
    } else {
      const folderId = getFolder(type === 'comparison' ? 'comparisonFolders' : 'statisticFolders', content, choice, existing);
      const blank = type === 'comparison' ? newComparison(content.title) : newStatistic(content.title);
      const body = type === 'comparison' ? normalizeComparison(content, blank, choice.links, inspected.suggestions) :
        {...blank, ...selectFields(content, metadata.filter(key => key !== 'id')),
          blocks: content.blocks.map(block => ({...block, id: block.id ?? crypto.randomUUID()}))};
      result = put(documentStore[type], {
        ...body, id: existing?.id ?? blank.id, title: renamed(body.title, duplicate), folderId,
        exchangeId: existing?.exchangeId ?? (!duplicate ? content.id : undefined),
        createdAt: existing?.createdAt ?? now, updatedAt: now,
      });
    }
    planned[index] = {type, id: result.id, catalogId: result.catalogId, title: result.name ?? result.title};
  }
  return {writes, planned};
}

export function commitExchange(documents, options, expected) {
  const stores = names;
  let failure;
  return transact(stores, 'readwrite', transaction => {
    let saved;
    read(transaction, names, records => {
      try {
        const preview = inspectExchange(documents, records, options);
        if (exchangeFingerprint(preview) !== expected) throw new Error('Локалните данни са променени. Прегледай пакета отново.');
        const {writes, planned} = stageExchange(documents, records, options, preview);
        for (const [store, items] of Object.entries(writes)) {
          for (const item of items) transaction.objectStore(store).put(item);
        }
        saved = planned;
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    });
    return () => saved;
  }).catch(error => { throw failure ?? error; });
}
