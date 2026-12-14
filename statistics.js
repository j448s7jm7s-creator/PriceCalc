import {documentLibrary} from './comparison-db.js';
import {comparisonDate} from './comparisons.js';

export const blockTypes = {
  title: 'Заглавие', subtitle: 'Подзаглавие', text: 'Форматиран текст', horizontal: 'Хоризонтална диаграма',
  vertical: 'Вертикална диаграма', line: 'Линейна графика', pie: 'Кръгова диаграма', table: 'Таблица',
  image: 'Изображение', link: 'Интернет линк', divider: 'Разделителна линия',
};
export const chartTypes = new Set(['horizontal', 'vertical', 'line', 'pie']);

export function newStatistic(title, folderId = null) {
  const now = new Date().toISOString();
  return {id: crypto.randomUUID(), schemaVersion: 1, title, subtitle: '', date: comparisonDate(),
    source: '', notes: '', tags: [], folderId, blocks: [], createdAt: now, updatedAt: now};
}

export const statistics = documentLibrary('statistics', 'statisticFolders', document => {
  const copy = newStatistic(document.title + ' — копие', document.folderId);
  return {...document, id: copy.id, title: copy.title, createdAt: copy.createdAt,
    blocks: document.blocks.map(block => ({...block, id: crypto.randomUUID()}))};
}, 'Статистиката вече не съществува.');

export function statisticMatches(document, query) {
  const terms = query.normalize('NFC').toLocaleLowerCase('bg').trim().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const text = [document.title, document.subtitle, document.source, document.notes, document.date, ...document.tags];
  for (const block of document.blocks) {
    text.push(block.title, block.text, block.alt, block.caption, block.label, block.url, block.unit, ...block.columns ?? []);
    for (const point of block.values ?? []) text.push(point.label, point.value);
    for (const row of block.rows ?? []) text.push(...row);
  }
  const content = text.join(' ').normalize('NFC').toLocaleLowerCase('bg');
  return terms.every(term => content.includes(term));
}
