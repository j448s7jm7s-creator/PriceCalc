import {normalizeKey, planImport} from './import-model.js';

const name = 'pricecalc';
export const databaseVersion = 4;

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, databaseVersion);
    request.onupgradeneeded = ({oldVersion}) => {
      if (oldVersion < 1) {
        const db = request.result;
        db.createObjectStore('settings', {keyPath: 'key'});
        db.createObjectStore('catalogs', {keyPath: 'id'});
        const articles = db.createObjectStore('articles', {keyPath: 'id'});
        articles.createIndex('catalogId', 'catalogId');
      }
      if (oldVersion < 2) {
        const history = request.result.createObjectStore('priceHistory', {keyPath: 'id', autoIncrement: true});
        history.createIndex('articleId', 'articleId');
        request.transaction.objectStore('articles').createIndex('catalogImportKey', ['catalogId', 'importKey'], {unique: true});
      }
      if (oldVersion < 3) {
        request.result.createObjectStore('comparisons', {keyPath: 'id'});
        request.result.createObjectStore('comparisonFolders', {keyPath: 'id'});
      }
      if (oldVersion < 4) {
        request.result.createObjectStore('statistics', {keyPath: 'id'});
        request.result.createObjectStore('statisticFolders', {keyPath: 'id'});
      }
    };
    request.onblocked = () => reject(new Error('Затвори другите прозорци на TheRepository и презареди.'));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

let connection;
export async function transact(stores, mode, operation) {
  connection ??= openDatabase();
  const db = await connection;
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    transaction.onabort = () => reject(transaction.error ?? new Error('Записът е прекъснат.'));
    try {
      const result = operation(transaction);
      transaction.oncomplete = () => resolve(result());
    } catch (error) {
      transaction.abort();
      reject(error);
    }
  });
}

export function readWorkspace() {
  return transact(['settings', 'catalogs', 'articles'], 'readonly', transaction => {
    const settings = transaction.objectStore('settings');
    const theme = settings.get('theme');
    const mode = settings.get('priceMode');
    const recent = settings.get('recentSearches');
    const supplierSites = settings.get('supplierSites');
    const catalogs = transaction.objectStore('catalogs').getAll();
    const articles = transaction.objectStore('articles').getAll();
    return () => ({theme: theme.result?.value ?? 'system', priceMode: mode.result?.value ?? 'gross',
      recentSearches: recent.result?.value ?? [], supplierSites: supplierSites.result?.value ?? [], catalogs: catalogs.result, articles: articles.result});
  });
}

export function saveTheme(value) {
  return saveSetting('theme', value);
}

export function saveSetting(key, value) {
  return transact(['settings'], 'readwrite', transaction => {
    transaction.objectStore('settings').put({key, value});
    return () => undefined;
  });
}

export function saveRecord(store, fields, id) {
  const newArticle = store === 'articles' && !id;
  return transact(newArticle ? [store, 'catalogs'] : [store], 'readwrite', transaction => {
    const records = transaction.objectStore(store);
    const updatedAt = new Date().toISOString();
    if (id) {
      const previous = records.get(id);
      previous.onsuccess = () => {
        if (!previous.result) {
          transaction.abort();
          return;
        }
        records.put({...previous.result, ...fields, updatedAt, revision: crypto.randomUUID()});
      };
    } else {
      const add = () => records.add({...fields, id: crypto.randomUUID(), createdAt: updatedAt, updatedAt});
      if (newArticle) {
        const catalog = transaction.objectStore('catalogs').get(fields.catalogId);
        catalog.onsuccess = () => {
          if (catalog.result) add();
          else transaction.abort();
        };
      } else add();
    }
    return () => undefined;
  });
}

export function saveArticleFavorite(id, favorite) {
  return transact(['articles'], 'readwrite', transaction => {
    const articles = transaction.objectStore('articles');
    const request = articles.get(id);
    request.onsuccess = () => {
      if (!request.result) transaction.abort();
      else articles.put({...request.result, favorite, revision: crypto.randomUUID()});
    };
    return () => undefined;
  });
}

export function saveQuoteDiscount(store, id, quoteDiscountBps) {
  return transact([store], 'readwrite', transaction => {
    const records = transaction.objectStore(store);
    const request = records.get(id);
    request.onsuccess = () => {
      if (!request.result) transaction.abort();
      else records.put({...request.result, quoteDiscountBps, revision: crypto.randomUUID()});
    };
    return () => undefined;
  });
}

export function deleteCatalog(id) {
  return transact(['catalogs', 'articles'], 'readwrite', transaction => {
    const articles = transaction.objectStore('articles');
    const request = articles.index('catalogId').openKeyCursor(id);
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        articles.delete(cursor.primaryKey);
        cursor.continue();
      } else {
        transaction.objectStore('catalogs').delete(id);
      }
    };
    return () => undefined;
  });
}

export function readCatalogArticles(catalogId) {
  return transact(['articles'], 'readonly', transaction => {
    const request = transaction.objectStore('articles').index('catalogId').getAll(catalogId);
    return () => request.result;
  });
}

export async function commitImport({rows, sourceId, catalogId, name, fingerprint, excelMapping}) {
  let failure;
  try {
    return await transact(['catalogs', 'articles'], 'readwrite', transaction => {
      const catalogs = transaction.objectStore('catalogs');
      const articles = transaction.objectStore('articles');
      const target = catalogId ? catalogs.get(catalogId) : catalogs.getAll();
      let result;
      target.onsuccess = () => {
        if (catalogId && !target.result) {
          failure = new Error('Избраният каталог вече не съществува.');
          transaction.abort();
          return;
        }
        if (!catalogId && target.result.some(catalog => normalizeKey(catalog.name) === normalizeKey(name))) {
          failure = new Error('Вече има каталог с това име. Избери го и прегледай импорта отново.');
          transaction.abort();
          return;
        }
        const id = catalogId ?? crypto.randomUUID();
        const previous = articles.index('catalogId').getAll(id);
        previous.onsuccess = () => {
          try {
            const plan = planImport(rows, previous.result, sourceId);
            if (plan.fingerprint !== fingerprint) throw new Error('Данните са променени. Прегледай импорта отново.');
            const now = new Date().toISOString();
            if (!catalogId) catalogs.add({id, name, importSource: sourceId, createdAt: now, updatedAt: now, pricesUpdatedAt: now, ...(excelMapping && {excelMapping})});
            else if (plan.changes.length || excelMapping) catalogs.put({...target.result,
              ...(plan.changes.length && {pricesUpdatedAt: now}), ...(excelMapping && {excelMapping})});
            for (const {previous: old, fields} of plan.changes) {
              const articleId = old?.id ?? crypto.randomUUID();
              const article = {
                ...old, ...fields, id: articleId, catalogId: id,
                createdAt: old?.createdAt ?? now, updatedAt: now, pricesUpdatedAt: now, revision: crypto.randomUUID(),
              };
              articles.put(article);
            }
            result = {id, created: plan.created, updated: plan.updated, unchanged: plan.unchanged};
          } catch (error) {
            failure = error;
            transaction.abort();
          }
        };
      };
      return () => result;
    });
  } catch (error) {
    throw failure ?? error;
  }
}
