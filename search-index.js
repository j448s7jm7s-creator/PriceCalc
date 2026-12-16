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

const codeFields = ['code', 'orderCode', 'barcode', 'manufacturerCode', 'manufacturerInd', 'externalId'];
const primaryFields = ['name', 'manufacturer', 'supplier'];
const metadataFields = new Set(['id', 'catalogId', 'revision', 'exchangeId', 'importKey',
  'createdAt', 'updatedAt', 'updatedDate', 'pricesUpdatedAt', 'gross', 'net', 'favorite']);
const mediaFields = new Set(['images', 'image', 'data', 'dataUrl', 'base64']);

export function searchArticlePayload(article) {
  const {images, ...fields} = article;
  if (Array.isArray(images)) {
    fields.imageText = images.flatMap(image => [image?.alt, image?.caption].filter(Boolean));
  } else if (typeof images === 'string' && !/^data:/i.test(images)) fields.imageText = images;
  return fields;
}

function indexTextFields(value, addText) {
  if (typeof value === 'string') {
    if (!/^data:/i.test(value)) addText(value);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      if (!metadataFields.has(key) && !mediaFields.has(key)) indexTextFields(nested, addText);
    }
  }
}

export function projectArticles(articles, catalogs = []) {
  const discounts = new Map(catalogs.map(catalog => [catalog.id, catalog.quoteDiscountBps]));
  return articles.map(article => ({
    ...searchArticlePayload(article),
    nominalLength: moventoNominalLength(article),
    kind: article.kind || 'article',
    gross: indexedPrice(article, 'gross', discounts.get(article.catalogId)),
    net: indexedPrice(article, 'net', discounts.get(article.catalogId)),
  }));
}

function trigrams(word) {
  const grams = new Set();
  for (let i = 0; i + 2 < word.length; i++) grams.add(word.slice(i, i + 3));
  return grams;
}

function lowerBound(sorted, key) {
  let left = 0;
  let right = sorted.length;
  while (left < right) {
    const mid = (left + right) >>> 1;
    if (sorted[mid] < key) left = mid + 1;
    else right = mid;
  }
  return left;
}

function combinedMatches(postings) {
  if (!postings.length) return new Map();
  if (postings.length === 1) return postings[0];
  const [first, ...rest] = [...postings].sort((a, b) => a.size - b.size);
  const hits = new Map();
  for (const [id, score] of first) {
    let total = score;
    for (const posting of rest) {
      const match = posting.get(id);
      if (match === undefined) { total = 0; break; }
      total += match;
    }
    if (total) hits.set(id, total);
  }
  return hits;
}

export class SearchIndex {
  constructor(articles, catalogs) {
    this.articles = articles.map(({id, name, gross, net}) => ({id, name, gross, net}));
    this.catalogs = new Map(catalogs.map(({id, name}) => [id, name]));
    this.words = new Map();
    this.codes = new Map();
    this.expansions = new Map();
    const parsedText = new Map();
    const handled = new Set([...primaryFields, ...codeFields, 'specifications', 'dimensions', 'nominalLength']);
    this.records = articles.map((article, id) => {
      const dimensions = new Set();
      const addText = (text, weight, inferDimensions = false, dimensionsField = false) => {
        if (!text) return;
        const key = (dimensionsField ? 'd:' : 't:') + text;
        let parsed = parsedText.get(key);
        if (!parsed) {
          parsed = parse(text, dimensionsField, true);
          if (parsedText.size >= 256) parsedText.delete(parsedText.keys().next().value);
          parsedText.set(key, parsed);
        }
        for (const term of parsed.terms) addPosting(this.words, term, id, weight);
        if (inferDimensions) for (const dimension of parsed.dimensions) dimensions.add(dimension);
      };
      for (const field of primaryFields) addText(article[field], field === 'name' ? 14 : 9, field === 'name');
      for (const field of ['specifications', 'dimensions', 'nominalLength']) {
        indexTextFields(article[field], value => addText(value, 6, true, field !== 'specifications'));
      }
      for (const [field, value] of Object.entries(article)) {
        if (handled.has(field) || metadataFields.has(field) || mediaFields.has(field)) continue;
        indexTextFields(value, text => addText(text, 3, ['description', 'components', 'technicalCharacteristics'].includes(field)));
      }
      addText(this.catalogs.get(article.catalogId), 4);
      for (const field of codeFields) {
        const code = literal(article[field]);
        if (code) {
          addPosting(this.codes, code, id, 100);
          if (!/\d/.test(code)) addText(code, 12);
          if (/\d/.test(code)) addPosting(this.words, '!' + code, id, 12);
        }
      }
      return {
        facets: {...Object.fromEntries(facetKeys.filter(key => key !== 'dimensions')
          .map(key => [key, String(article[key] ?? '')])), dimensions},
        date: dateRank(article.updatedDate) || dateRank(article.updatedAt) || dateRank(article.createdAt),
      };
    });
    this.vocabulary = [...this.words.keys()].filter(word => /^[a-z]+$/.test(word)).sort();
    this.numbers = [...this.words.keys()].filter(word => /^#\d+(?:\.\d+)?$/.test(word)).sort();
    this.grams = new Map();
    this.lengths = new Map();
    for (const word of this.vocabulary) {
      if (!this.lengths.has(word.length)) this.lengths.set(word.length, []);
      this.lengths.get(word.length).push(word);
      for (const gram of trigrams(word)) {
        if (!this.grams.has(gram)) this.grams.set(gram, []);
        this.grams.get(gram).push(word);
      }
    }
  }

  matches(term, partialNumber = false, fuzzy = false) {
    const key = partialNumber ? 'prefix:' + term : fuzzy ? 'fuzzy:' + term : term;
    if (this.expansions.has(key)) return this.expansions.get(key);
    const result = fuzzy ? new Map(this.matches(term)) : new Map();
    const add = (word, score) => {
      for (const [id, weight] of this.words.get(word) ?? []) {
        result.set(id, Math.max(result.get(id) ?? 0, score + (weight / 10)));
      }
    };
    if (fuzzy) {
      const limit = term.length >= 8 ? 2 : 1;
      const letters = new Set(term);
      for (let length = Math.max(4, term.length - limit); length <= term.length + limit; length++) {
        for (const word of this.lengths.get(length) ?? []) {
          let missing = 0;
          for (const letter of letters) if (!word.includes(letter)) missing++;
          if (missing <= limit && !word.includes(term) && near(term, word, limit)) add(word, 2);
        }
      }
    } else {
      add(term, 9);
      if (partialNumber || /^[a-z]+$/.test(term)) {
        const vocabulary = partialNumber ? this.numbers : this.vocabulary;
        for (let i = lowerBound(vocabulary, term); vocabulary[i]?.startsWith(term); i++) {
          if (vocabulary[i] !== term) add(vocabulary[i], 6);
        }
      }
      if (/^[a-z]{4,}$/.test(term)) {
        let smallest;
        for (const gram of trigrams(term)) {
          const words = this.grams.get(gram) ?? [];
          if (!smallest || words.length < smallest.length) smallest = words;
        }
        for (const word of smallest) {
          if (!word.startsWith(term) && word.includes(term)) add(word, 4);
        }
      }
    }
    if (result.size <= 12000) {
      if (this.expansions.size >= 32) this.expansions.delete(this.expansions.keys().next().value);
      this.expansions.set(key, result);
    }
    return result;
  }

  search({query = '', filters = {}, mode = 'gross', sort = 'best', page = 0, pageSize = 50, submitted = false, favorites = null} = {}) {
    const terms = queryTerms(query);
    const direct = this.codes.get(literal(query));
    // A short, trailing number in a text query can be the start of a dimension.
    // Submitted queries, explicit units and complete three-digit lengths stay exact.
    const shortNumber = !submitted && /\s([1-9]\d?)$/.exec(query)?.[1];
    const partial = shortNumber && terms.some(term => /^[a-z]+$/.test(term)) ? '#' + shortNumber : null;
    const postings = terms.map(term => this.matches(term, term === partial));
    const canFuzz = term => /^[a-z]{4,64}$/.test(term) && !this.words.has(term);
    const browse = !query.trim();
    let candidates = browse ? this.articles.entries() : combinedMatches(postings);
    if (terms.length && !direct?.size && !candidates.size &&
        terms.some(canFuzz) && terms.every((term, i) => postings[i].size || canFuzz(term))) {
      candidates = combinedMatches(terms.map((term, i) => canFuzz(term) ? this.matches(term, false, true) : postings[i]));
    }

    const counts = Object.fromEntries(facetKeys.map(key => [key, new Map()]));
    const facetTotals = Object.fromEntries(facetKeys.map(key => [key, 0]));
    const hits = [];
    const priceCounts = {eligible: 0, matched: 0};
    const favoriteSet = favorites == null ? null : new Set(favorites);
    if (direct?.size) {
      const missing = [...direct.keys()].filter(id => !candidates.has(id));
      if (missing.length) {
        candidates = new Map(candidates);
        for (const id of missing) candidates.set(id, 0);
      }
    }
    const activeFacets = facetKeys.filter(key => filters[key]);
    const priceFiltered = filters.min != null || filters.max != null;
    for (const [id, rank] of candidates) {
      const score = browse ? 0 : rank;
      if (favoriteSet && !favoriteSet.has(this.articles[id].id)) continue;
      const {facets: values, date} = this.records[id];
      let excludedFacet;
      let failures = 0;
      for (const key of activeFacets) {
        const matches = key === 'dimensions' ? values[key].has(filters[key]) : values[key] === filters[key];
        if (!matches) {
          excludedFacet = key;
          failures++;
        }
      }
      if (failures > 1) continue;
      const article = this.articles[id];
      const price = article[mode];
      const pricePass = !priceFiltered || (price.comparable &&
        (filters.min == null || price.amount >= filters.min) &&
        (filters.max == null || price.amount <= filters.max));
      if (!failures && price.comparable) priceCounts.eligible++;
      if (!pricePass) continue;
      for (const key of failures ? [excludedFacet] : facetKeys) {
        facetTotals[key]++;
        const option = values[key];
        const counter = counts[key];
        if (key === 'dimensions') {
          for (const dimension of option) counter.set(dimension, (counter.get(dimension) ?? 0) + 1);
        } else if (option) counter.set(option, (counter.get(option) ?? 0) + 1);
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
