import {performance} from 'node:perf_hooks';
import {resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const source = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../', import.meta.url));
const {projectArticles, SearchIndex} = await import(pathToFileURL(resolve(source, 'search-index.js')));
const queries = ['movento 500', 'blum', 'bal kan', 'movetno 500', 'spezifichier', 'voda',
  'уникален заденстоп', 'монтаж', 'blum 110°', 'CODE.1234', ''];
const catalogs = Array.from({length: 8}, (_, i) => ({id: 'c' + i, name: 'Каталог ' + i}));

function uniqueWord(value) {
  let word = 'ref';
  for (let position = 0; position < 5; position++) {
    word += String.fromCharCode(97 + value % 26);
    value = Math.floor(value / 26);
  }
  return word;
}

for (const size of [10000, 50000, 100000]) {
  const articles = Array.from({length: size}, (_, i) => ({
    id: String(i), name: i % 3 === 0 ? 'MOVENTO 500 мм' : 'Панта 110°', code: 'CODE.' + i,
    manufacturer: i % 3 === 0 ? 'Blum' : 'Grass', supplier: 'Балкан Юг',
    catalogId: 'c' + (i % 8), category: i % 2 ? 'Панти' : 'Водачи',
    specifications: 'Усилен профил с плавно затваряне',
    description: 'Матово покритие и скрит монтаж. '.repeat(24) + uniqueWord(i) +
      (i % 31 === 0 ? ' уникален заденстоп' : ''),
    listGrossPriceCents: i % 10000 + 200,
  }));
  const start = performance.now();
  const index = new SearchIndex(projectArticles(articles, catalogs), catalogs);
  const buildMs = performance.now() - start;
  const times = queries.map(query => {
    const start = performance.now();
    const {total} = index.search({query});
    return {query, ms: Number((performance.now() - start).toFixed(2)), total};
  });
  const sorted = times.map(entry => entry.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({size, buildMs: Number(buildMs.toFixed(1)), medianMs: sorted[5], maxMs: sorted.at(-1), times}));
}
