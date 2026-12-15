import {moventoNominalLength} from './movento-dimensions.js';
import {priceQuote} from './search-prices.js';

export const facets = {
  catalogId: 'Каталог', manufacturer: 'Производител', supplier: 'Доставчик',
  category: 'Категория', subcategory: 'Подкатегория', dimensions: 'Размер', kind: 'Вид',
};

export const articleKinds = {kit: 'Комплект', component: 'Самостоятелен компонент', article: 'Самостоятелен артикул'};
const facetKeys = Object.keys(facets);
const collator = new Intl.Collator('bg', {numeric: true, sensitivity: 'base'});
const transliteration = {
  а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l',
  м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts',
  ч: 'ch', ш: 'sh', щ: 'sht', ъ: 'a', ь: 'y', ю: 'yu', я: 'ya', ѝ: 'i',
};
const synonyms = new Map();
for (const group of [
  ['byalo', 'bqlo', 'byala', 'bqla', 'beli', 'white'],
  ['sivo', 'siva', 'sivi', 'siv', 'gray', 'grey'],
  ['cherno', 'cherna', 'cherni', 'black'],
  ['palno', 'palna', 'pulno', 'pulna', 'full'],
  ['chastichno', 'partial'],
  ['panta', 'panti', 'hinge', 'hinges'],
  ['vodyach', 'vodyachi', 'runner', 'runners'],
  ['blumotion', 'bm'],
]) {
  for (const word of group) synonyms.set(word, group[0]);
}

const literal = value => String(value ?? '').normalize('NFC').trim().toLowerCase();
export function fold(value) {
  return literal(value)
    .replace(/[а-яѝ]/g, character => transliteration[character] ?? character)
    .normalize('NFKD').replace(/\p{M}/gu, '')
    .replace(/\btip[\s-]+on\b/g, 'tipon');
}

const number = '\\d+(?:[.,]\\d+)?';
const units = 'mm|cm|kg|grad(?:usa)?|deg(?:rees?)?|°';
const tokens = new RegExp(
  '(' + number + ')\\s*(' + units + ')(?![a-z0-9])|' +
  '(' + number + ')(?![a-z0-9]|[.,]\\d)|[a-z0-9]+(?:[./_-][a-z0-9]+)*', 'g',
);
const simpleWords = /[a-z]+/g;
const dimensionGroup = new RegExp(
  '(' + number + '(?:\\s*x\\s*' + number + ')+)\\s*(' + units + ')(?![a-z0-9])', 'g',
);
const dimensionSeparator = /\s*x\s*/g;

function parse(value, dimensionField = false, indexVariants = false) {
  const terms = new Set();
  const dimensions = new Set();
  const source = String(value ?? '').replace(/(\d)\s*[хx×]\s*(?=\d)/gi, '$1x');
  const text = fold(source)
    .replace(dimensionGroup, (_, chain, unit) => chain.split(dimensionSeparator).map(value => value + unit).join(' '))
    .replace(/(\d)x(?=\d)/g, '$1 ');
  for (const match of text.matchAll(tokens)) {
    const [, unitValue, unit, plain] = match;
    if (unit) {
      const scalar = Number(unitValue.replace(',', '.'));
      const normalizedUnit = unit === 'cm' ? 'mm' : unit === 'kg' ? 'kg' : unit === 'mm' ? 'mm' : '°';
      const metric = unit === 'cm' ? Number((scalar * 10).toFixed(9)) : scalar;
      const key = dimensionKey(metric, normalizedUnit);
      terms.add('#' + key);
      terms.add('#' + metric);
      dimensions.add(key);
    } else if (plain) {
      const scalar = String(Number(plain.replace(',', '.')));
      terms.add('#' + scalar);
      if (dimensionField) dimensions.add(scalar);
    } else if (/\d/.test(match[0])) {
      terms.add('!' + match[0]);
      // Product names can join a short series and its variant, for example HF1.
      const variant = indexVariants && /^([a-z]{1,3})(\d{1,2})$/.exec(match[0]);
      if (variant) {
        terms.add(variant[1]);
        terms.add('#' + Number(variant[2]));
      }
    } else {
      for (const word of match[0].match(simpleWords) ?? []) terms.add(synonyms.get(word) ?? word);
    }
  }
  return {terms, dimensions};
}

function dimensionKey(value, unit) {
  const label = {mm: ' мм', kg: ' кг', '°': '°'}[unit];
  return value + label;
}

function queryTerms(query) {
  const {terms, dimensions} = parse(query);
  for (const dimension of dimensions) terms.delete('#' + Number.parseFloat(dimension));
  return [...terms];
}

function dateRank(value) {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(value ?? '');
  const date = match ? Date.UTC(Number(match[3]), Number(match[2]) - 1, Number(match[1])) : Date.parse(value);
  return Number.isFinite(date) ? date : 0;
}

// Bounded Levenshtein with adjacent transpositions for common typing errors.
function near(query, word, limit) {
  if (Math.abs(query.length - word.length) > limit) return false;
  let older = [];
  let previous = Array.from({length: word.length + 1}, (_, index) => index);
  let current = new Array(word.length + 1);
  for (let i = 1; i <= query.length; i++) {
    current[0] = i;
    let minimum = i;
    for (let j = 1; j <= word.length; j++) {
      let cost = Math.min(previous[j] + 1, current[j - 1] + 1,
        previous[j - 1] + Number(query[i - 1] !== word[j - 1]));
      if (i > 1 && j > 1 && query[i - 1] === word[j - 2] && query[i - 2] === word[j - 1]) {
        cost = Math.min(cost, older[j - 2] + 1);
      }
      current[j] = cost;
      minimum = Math.min(minimum, cost);
    }
    if (minimum > limit) return false;
    [older, previous, current] = [previous, current, older];
  }
  return previous[word.length] <= limit;
}

function addPosting(index, key, id, weight) {
  if (!index.has(key)) index.set(key, new Map());
  const posting = index.get(key);
  posting.set(id, Math.max(weight, posting.get(id) ?? 0));
}

function indexedPrice(article, mode, discount) {
  const {amount, comparable} = priceQuote(article, mode, discount);
  return {amount, comparable};
}

export function projectArticles(articles, catalogs = []) {
  const discounts = new Map(catalogs.map(catalog => [catalog.id, catalog.quoteDiscountBps]));
  return articles.map(article => ({
    ...Object.fromEntries(['id', 'name', 'code', 'orderCode', 'barcode', 'manufacturerCode', 'manufacturerInd',
      'externalId', 'catalogId', 'manufacturer', 'supplier', 'category', 'subcategory', 'family',
      'specifications', 'dimensions', 'description', 'notes', 'updatedDate', 'updatedAt', 'createdAt']
      .map(field => [field, article[field]])),
    nominalLength: moventoNominalLength(article),
    kind: article.kind || 'article',
    gross: indexedPrice(article, 'gross', discounts.get(article.catalogId)),
    net: indexedPrice(article, 'net', discounts.get(article.catalogId)),
  }));
}

export class SearchIndex {
  constructor(articles, catalogs) {
    this.articles = articles;
    this.catalogs = new Map(catalogs.map(({id, name}) => [id, name]));
    this.words = new Map();
    this.codes = new Map();
    this.expansions = new Map();
    this.records = articles.map((article, id) => {
      const dimensions = new Set();
      const addText = (text, weight, inferDimensions = false, dimensionsField = false) => {
        if (!text) return;
        const parsed = parse(text, dimensionsField, true);
        for (const term of parsed.terms) addPosting(this.words, term, id, weight);
        if (inferDimensions) for (const dimension of parsed.dimensions) dimensions.add(dimension);
      };
      addText(article.name, 9, true);
      addText(article.specifications, 6, true);
      addText(article.dimensions, 6, true, true);
      addText(article.nominalLength, 6, true, true);
      addText(article.description, 4, true);
      for (const field of ['category', 'subcategory', 'family', 'manufacturer', 'supplier', 'notes']) addText(article[field], 3);
      addText(this.catalogs.get(article.catalogId), 2);
      for (const field of ['code', 'orderCode', 'barcode', 'manufacturerCode', 'manufacturerInd', 'externalId']) {
        const code = literal(article[field]);
        if (code) {
          addPosting(this.codes, code, id, 100);
          if (/\d/.test(code)) addPosting(this.words, '!' + code, id, 10);
        }
      }
      return {
        facets: {...Object.fromEntries(facetKeys.filter(key => key !== 'dimensions')
          .map(key => [key, String(article[key] ?? '')])), dimensions},
        date: dateRank(article.updatedDate) || dateRank(article.updatedAt) || dateRank(article.createdAt),
      };
    });
    this.vocabulary = [...this.words.keys()].filter(word => /^[a-z]+$/.test(word));
    this.numbers = [...this.words.keys()].filter(word => /^#\d+(?:\.\d+)?$/.test(word));
  }

  matches(term, partialNumber = false) {
    const key = partialNumber ? 'prefix:' + term : term;
    if (this.expansions.has(key)) return this.expansions.get(key);
    const result = new Map();
    const add = (word, score) => {
      for (const [id, weight] of this.words.get(word) ?? []) {
        result.set(id, Math.max(result.get(id) ?? 0, score + (weight / 10)));
      }
    };
    add(term, 9);
    if (partialNumber) {
      for (const word of this.numbers) if (word !== term && word.startsWith(term)) add(word, 6);
    }
    if (/^[a-z]+$/.test(term)) {
      for (const word of this.vocabulary) {
        if (word === term) continue;
        if (word.startsWith(term)) add(word, 6);
        else if (term.length >= 4 && word.includes(term)) add(word, 4);
        else if (term.length >= 4 && word.length >= 4 &&
            near(term, word, term.length >= 8 ? 2 : 1)) add(word, 2);
      }
    }
    if (this.expansions.size >= 64) this.expansions.delete(this.expansions.keys().next().value);
    this.expansions.set(key, result);
    return result;
  }

  search({query = '', filters = {}, mode = 'gross', sort = 'best', page = 0, pageSize = 50, submitted = false, favorites = null} = {}) {
    const terms = queryTerms(query);
    const direct = this.codes.get(literal(query));
    // A short, trailing number in a text query can be the start of a dimension.
    // Submitted queries, explicit units and complete three-digit lengths stay exact.
    const shortNumber = !submitted && /\s([1-9]\d?)$/.exec(query)?.[1];
    const partial = shortNumber && terms.some(term => /^[a-z]+$/.test(term)) ? '#' + shortNumber : null;
    const postings = terms.map(term => this.matches(term, term === partial)).sort((a, b) => a.size - b.size);
    let candidates;
    if (postings.length) {
      const [first, ...rest] = postings;
      candidates = new Map();
      for (const [id, score] of first) {
        if (rest.every(posting => posting.has(id))) {
          candidates.set(id, rest.reduce((total, posting) => total + posting.get(id), score));
        }
      }
    } else if (!query.trim()) {
      candidates = new Map(this.articles.map((_, id) => [id, 0]));
    } else {
      candidates = new Map();
    }
    for (const [id] of direct ?? []) if (!candidates.has(id)) candidates.set(id, 0);

    const counts = Object.fromEntries(facetKeys.map(key => [key, new Map()]));
    const facetTotals = Object.fromEntries(facetKeys.map(key => [key, 0]));
    const hits = [];
    const priceCounts = {eligible: 0, matched: 0};
    const favoriteSet = favorites == null ? null : new Set(favorites);
    for (const [id, score] of candidates) {
      if (favoriteSet && !favoriteSet.has(this.articles[id].id)) continue;
      const {facets: values, date} = this.records[id];
      let excludedFacet;
      let failures = 0;
      for (const key of facetKeys) {
        if (!filters[key]) continue;
        const matches = key === 'dimensions' ? values[key].has(filters[key]) : values[key] === filters[key];
        if (!matches) {
          excludedFacet = key;
          failures++;
        }
      }
      if (failures > 1) continue;
      const article = this.articles[id];
      const price = article[mode];
      const priceFiltered = filters.min != null || filters.max != null;
      const pricePass = !priceFiltered || (price.comparable &&
        (filters.min == null || price.amount >= filters.min) &&
        (filters.max == null || price.amount <= filters.max));
      if (!failures && price.comparable) priceCounts.eligible++;
      if (!pricePass) continue;
      for (const key of failures ? [excludedFacet] : facetKeys) {
        facetTotals[key]++;
        const options = key === 'dimensions' ? values[key] : [values[key]];
        for (const option of options) {
          if (option) counts[key].set(option, (counts[key].get(option) ?? 0) + 1);
        }
      }
      if (!failures) {
        if (price.comparable) priceCounts.matched++;
        hits.push({id, score, price: price.comparable ? price.amount : null, date, exact: Number(direct?.has(id) ?? false)});
      }
    }
    hits.sort((a, b) => {
      if (a.exact !== b.exact) return b.exact - a.exact;
      if (sort === 'low' || sort === 'high') {
        if ((a.price == null) !== (b.price == null)) return Number(a.price == null) - Number(b.price == null);
        if (a.price !== b.price) return sort === 'low' ? a.price - b.price : b.price - a.price;
      }
      if (sort === 'recent' && a.date !== b.date) return b.date - a.date;
      if (sort === 'alpha') return collator.compare(this.articles[a.id].name, this.articles[b.id].name) || a.id - b.id;
      return b.score - a.score || a.id - b.id;
    });
    const total = hits.length;
    const currentPage = Math.max(0, Math.min(page, Math.ceil(total / pageSize) - 1));
    return {
      total, page: currentPage, pageSize, priceCounts, facetTotals,
      ids: hits.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(hit => this.articles[hit.id].id),
      facets: Object.fromEntries(facetKeys.map(key => [key, [...counts[key]].map(([value, count]) => ({
        value, count, label: key === 'catalogId' ? this.catalogs.get(value) ?? value :
          key === 'kind' ? articleKinds[value] ?? value : value,
      })).sort((a, b) => collator.compare(a.label, b.label))])),
    };
  }
}
