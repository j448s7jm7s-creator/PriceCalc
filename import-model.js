export const priceFields = {
  priceCents: 'Цена с неуточнен вид',
  listPriceCents: 'Каталожна цена',
  individualPriceCents: 'Индивидуална цена',
  netPriceCents: 'Цена без ДДС',
  grossPriceCents: 'Цена с ДДС',
  listNetPriceCents: 'Каталожна цена без ДДС',
  listGrossPriceCents: 'Каталожна цена с ДДС',
  individualNetPriceCents: 'Индивидуална цена без ДДС',
  individualGrossPriceCents: 'Индивидуална цена с ДДС',
};

export const articleFields = {
  manufacturer: 'Производител', supplier: 'Доставчик', orderCode: 'Код за поръчка',
  barcode: 'Баркод', category: 'Категория', subcategory: 'Подкатегория',
  description: 'Описание', specifications: 'Технически характеристики', dimensions: 'Размери', unit: 'Мерна единица',
  updatedDate: 'Дата на актуализация', notes: 'Бележки', images: 'Изображения',
  links: 'Интернет линкове', discount: 'Отстъпка (%)',
};

export function eurosToCents(value) {
  const text = String(value).trim().replace(/[\s\u00a0]/g, '').replace(',', '.');
  if (!/^\d+(?:\.\d+)?$/.test(text)) throw new Error('Невалидна цена.');
  const [whole, fraction = ''] = text.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0').slice(0, 2)) +
    Number((fraction[2] ?? '0') >= '5');
  if (!Number.isSafeInteger(result)) throw new Error('Цената е извън допустимия диапазон.');
  return result;
}

export const normalizeKey = value => String(value ?? '').trim().normalize('NFC').toLowerCase();

export function articleKey(article) {
  if (article.code) return 'code:' + normalizeKey(article.code);
  if (article.orderCode) return 'order:' + normalizeKey(article.orderCode);
  if (article.barcode) return 'barcode:' + normalizeKey(article.barcode);
  return 'name:' + normalizeKey(article.name);
}

export function priceSnapshot(article = {}) {
  return Object.fromEntries(Object.keys(priceFields)
    .filter(field => article[field] != null).map(field => [field, article[field]]));
}

export function planImport(rows, existing, sourceId) {
  const authoritative = sourceId === 'gstroy-blum-v20';
  const bySource = new Map();
  const byArticle = new Map();
  const standardByName = new Map();
  for (const article of existing) {
    if (article.importKey) bySource.set(article.importKey, article);
    const key = articleKey(article);
    byArticle.set(key, byArticle.has(key) ? null : article);
    if (article.importKey?.startsWith('standard:')) {
      const name = normalizeKey(article.name);
      standardByName.set(name, standardByName.has(name) ? null : article);
    }
  }
  const changes = [];
  const conflicts = [];
  let unchanged = 0;
  let created = 0;
  let updated = 0;
  const observed = [];
  const claimed = new Set();

  for (const {source, data} of rows) {
    const key = articleKey(data);
    const importKey = sourceId + ':' + (data.externalId ? 'external:' + normalizeKey(data.externalId) : key);
    const keyed = authoritative ? undefined : byArticle.get(key);
    const matched = bySource.get(importKey);
    if ((matched && keyed && keyed.id !== matched.id) ||
        (!matched && (keyed === null || (keyed?.importKey && data.externalId && keyed.importKey !== importKey)))) {
      conflicts.push({source, message: 'Няколко възможни записа. Използвай еднозначен идентификатор или код.'});
      continue;
    }
    const name = normalizeKey(data.name);
    const previous = matched ?? keyed ?? (sourceId === 'standard' && keyed === undefined ?
      (key.startsWith('name:') ? standardByName.get(name) : bySource.get('standard:name:' + name)) : null);
    if (previous === null && sourceId === 'standard' && key.startsWith('name:') &&
        standardByName.get(name) === null) {
      conflicts.push({source, message: 'Няколко записа с това име. Посочи колоната с артикулните номера.'});
      continue;
    }
    if (previous && claimed.has(previous.id)) {
      conflicts.push({source, message: 'Повече от един ред се отнася до същия локален запис.'});
      continue;
    }
    if (previous) claimed.add(previous.id);
    const fields = {...data, importKey};
    observed.push([previous?.id, previous?.revision ?? previous?.updatedAt]);
    if (previous && Object.entries(fields).every(([field, value]) =>
      JSON.stringify(previous[field]) === JSON.stringify(value))) {
      unchanged++;
    } else {
      changes.push({previous, fields});
      if (previous) updated++;
      else created++;
    }
  }

  return {changes, conflicts, created, updated, unchanged,
    fingerprint: JSON.stringify([observed, conflicts.map(item => item.source)])};
}
