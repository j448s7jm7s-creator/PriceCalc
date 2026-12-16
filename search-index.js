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
  ['vodyach', 'vodyachi', 'vodach', 'vodachi', 'runner', 'runners'],
  ['profil', 'profili', 'profile', 'profiles'],
  ['drazhka', 'drazhki', 'handle', 'handles'],
  ['aluminiev', 'al', 'aluminieva', 'aluminievi', 'aluminievo', 'aluminiy', 'aluminum', 'aluminium'],
  ['zlatna', 'zlaten', 'zlatni', 'zlatno', 'gold'],
  ['mehanizam', 'mehanizmi', 'mechanism', 'mechanisms'],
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
  '(' + number + ')(?![a-z0-9]|[.,]\\d|[._/-][a-z0-9])|[a-z0-9]+(?:[./_-][a-z0-9]+)*', 'g',
);
const simpleWords = /[a-z]+/g;
const dimensionGroup = new RegExp(
  '(' + number + '(?:\\s*x\\s*' + number + ')+)\\s*(' + units + ')(?![a-z0-9])', 'g',
);
const dimensionSeparator = /\s*x\s*/g;
const namedMeasure = /(?:\bdalzhina|\bshirina|\bvisochina|\bdebelina|\brazmer|\bdiametar|\btovar(?:onosimost)?|\blength|\bwidth|\bheight|\bthickness|\bdiameter|\bload)\s*[:=]?\s*(\d+(?:[.,]\d+)?)/g;

function parse(value, dimensionField = false, indexVariants = false) {
  const terms = new Set();
  const dimensions = new Set();
  const numericTerms = new Set();
  const variants = new Set();
  const bareTerms = new Set();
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
      numericTerms.add('#' + key);
      numericTerms.add('#' + metric);
      dimensions.add(key);
    } else if (plain) {
      const scalar = String(Number(plain.replace(',', '.')));
      terms.add('#' + scalar);
      bareTerms.add('#' + scalar);
      if (dimensionField) dimensions.add(scalar);
    } else if (/\d/.test(match[0])) {
      terms.add('!' + match[0]);
      // Product names can join a short series and its variant, for example HF1.
      const variant = indexVariants && /^([a-z]{1,3})(\d{1,2})$/.exec(match[0]);
      if (variant) {
        terms.add(variant[1]);
        terms.add('#' + Number(variant[2]));
        variants.add('#' + Number(variant[2]));
      }
    } else {
      for (const word of match[0].match(simpleWords) ?? []) terms.add(synonyms.get(word) ?? word);
    }
  }
  if (indexVariants) for (const match of text.matchAll(namedMeasure)) {
    const tail = text.slice(match.index + match[0].length);
    if (/^\s*(?:mm|cm|m|kg|grad(?:usa)?|deg(?:rees?)?|°)(?![a-z0-9])/.test(tail)) continue;
    const number = Number(match[1].replace(',', '.'));
    numericTerms.add('#' + number);
    if (!/^(?:tovar|load)/.test(match[0])) {
      const key = dimensionKey(number, 'mm');
      numericTerms.add('#' + key);
      terms.add('#' + key);
      dimensions.add(key);
    }
  }
  return {terms, dimensions, numericTerms, variants, bareTerms};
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

const codeFields = ['code', 'orderCode', 'manufacturerCode', 'manufacturerInd'];
const ignoredIdentifiers = new Set(['barcode', 'externalId', 'nomenclatureId', 'systemId', ...codeFields]);
const primaryFields = ['name', 'manufacturer', 'supplier'];
const metadataFields = new Set(['id', 'catalogId', 'revision', 'exchangeId', 'importKey', 'kind',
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
      if (!metadataFields.has(key) && !ignoredIdentifiers.has(key) && !mediaFields.has(key)) indexTextFields(nested, addText);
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

const entityFields = {
  manufacturer: 'maker', brand: 'maker', supplier: 'supplier',
  category: 'taxonomy', subcategory: 'taxonomy', family: 'taxonomy', kind: 'kind', catalogId: 'catalog',
};
const identityAliases = new Map([
  ['gstroi', 'gstroy'], ['gtroy', 'gstroy'], ['g stroy', 'gstroy'],
  ['saleks', 'salex'], ['balkan jug', 'balkan yug'], ['balkan iug', 'balkan yug'], ['d conti', 'dconti'], ['dkonti', 'dconti'],
]);
const commonProductTypes = new Set([
  'panta', 'vodyach', 'profil', 'drazhka', 'mehanizam', 'koshnitsa',
  'ploshtadki', 'ploskost', 'ploskosti', 'kant', 'kantove', 'skoba', 'skobi',
  'postavka', 'postavki', 'konektor', 'konektori', 'vint', 'vintove',
]);
const emptyPosting = new Map();
const nonTypes = new Set(['za', 'ot', 's', 'v', 'na', 'i', 'po', 'pod', 'kam', 'for', 'with',
  'aluminiev', 'al', 'cherno', 'sivo', 'byalo', 'zlatna', 'stomana', 'mebelni', 'mebelna', 'palno', 'chastichno', 'izteglyane']);
const isTypeWord = word => word.length >= 4 && !nonTypes.has(word);
const headWords = value => {
  const head = fold(value).split(/\s+(?:za|kam|s|sas|for|with|vklyuchva|sadarzha|contains|includes|compatible\s+with|podhodyasht\w*\s+za)\s+/)[0];
  return (head.match(/[a-z]+/g) ?? []).slice(0, 5).map(word => synonyms.get(word) ?? word);
};
function entityKey(value, group) {
  const key = fold(value).replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
  if (group === 'taxonomy') return key.split(' ').map(word => synonyms.get(word) ?? word).join(' ');
  return identityAliases.get(key) ?? key;
}

function entityPostings(entities, group, value) {
  const canonical = entityKey(value, group);
  const identity = group + ':' + canonical;
  const keys = new Set([canonical]);
  if (group === 'supplier' && canonical.includes(' ')) keys.add(canonical.split(' ')[0]);
  for (const [alias, target] of identityAliases) if (target === canonical) keys.add(alias);
  let ids;
  for (const key of keys) {
    if (!key) continue;
    if (!entities.has(key)) entities.set(key, new Map());
    const entries = entities.get(key);
    ids ??= entries.get(identity) ?? new Set();
    entries.set(identity, ids);
  }
  return ids ?? new Set();
}

const currencyExpression = '(?:€|eur(?:o)?|евро)';
const moneyNumber = '(\\d{1,9}(?:[.,]\\d{1,2})?)';
const priceExpression = new RegExp(
  '(?:^|\\s)(?:от\\s+' + moneyNumber + '\\s*до\\s*' + moneyNumber +
  '|' + moneyNumber + '\\s*[-–—]\\s*' + moneyNumber +
  '|(до|от)\\s*' + moneyNumber + ')\\s*' + currencyExpression +
  '(?:\\s*(?:/|за\\s+)\\s*(бр(?:ой)?\\.?|комплект|к-т|м(?:етър)?|м²|m2|m|pcs?|set))?(?=$|[\\s,;.!?])', 'giu');
const moneyMention = new RegExp('(?:€\\s*\\d+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?\\s*(?:€|eur(?:o)?\\b|евро(?=$|\\s|[.,;])))', 'giu');
const contextualCode = /(?:\bcode|\bsku|(?:^|\s)(?:(?:артикулен\s+)?код|баркод|номенклатурен\s+идентификатор)|\bbarcode|\bnomenclature\s+id)\s*[:№]?\s*[\p{L}\d._/-]+/giu;
function withoutPriceAndCodes(value) {
  return String(value ?? '').replace(moneyMention, ' ').replace(contextualCode, ' ');
}
function unitKey(value) {
  const unit = fold(value).replace(/\.$/, '');
  if (/^(?:br|broy|pc|pcs|sht)$/.test(unit)) return 'piece';
  if (/^(?:komplekt|k-t|set)$/.test(unit)) return 'set';
  if (/^(?:m|metar|lm)$/.test(unit)) return 'metre';
  if (/^(?:m2|kv\s*m)$/.test(unit)) return 'square-metre';
  return unit;
}

function readQuery(raw) {
  const prices = [];
  let text = raw.replace(priceExpression, (_, lower, upper, dashLower, dashUpper, bound, amount, unit) => {
    const cents = value => value == null ? null : Math.round(Number(value.replace(',', '.')) * 100);
    prices.push({min: cents(lower ?? dashLower ?? (bound?.toLowerCase() === 'от' ? amount : null)),
      max: cents(upper ?? dashUpper ?? (bound?.toLowerCase() === 'до' ? amount : null)), unit: unitKey(unit)});
    return ' ';
  });
  const excluded = [];
  text = text.replace(/(?:^|\s)-("[^"]+"|[^\s]+)/g, (_, value) => {
    excluded.push(value.replace(/^"|"$/g, ''));
    return ' ';
  });
  return {text: text.trim(), excluded, prices};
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
    this.articles = articles.map(({id, name, gross, net, unit}) => ({id, name, gross, net, unit: unitKey(unit)}));
    this.catalogs = new Map(catalogs.map(({id, name}) => [id, name]));
    this.words = new Map();
    this.codes = new Map();
    this.entities = new Map();
    this.types = new Map();
    this.expansions = new Map();
    this.cachedPostings = 0;
    const parsedText = new Map();
    const entityCache = new Map();
    const typeWords = new Set();
    const handled = new Set([...primaryFields, ...codeFields, 'specifications', 'dimensions', 'nominalLength']);
    this.records = articles.map((article, id) => {
      const dimensions = new Set();
      const addText = (text, weight, inferDimensions = false, dimensionsField = false) => {
        if (!text) return;
        const key = (dimensionsField ? 'd:' : 't:') + text;
        let parsed = parsedText.get(key);
        if (!parsed) {
          parsed = parse(withoutPriceAndCodes(text), dimensionsField, true);
          if (parsedText.size >= 256) parsedText.delete(parsedText.keys().next().value);
          parsedText.set(key, parsed);
        }
        for (const term of parsed.terms) {
          if (!term.startsWith('#') || inferDimensions &&
              (dimensionsField || weight >= 14 || parsed.numericTerms.has(term) ||
                parsed.variants.has(term))) {
            addPosting(this.words, term, id, weight);
            if ((dimensionsField || weight >= 14) && /^#\d{3,}(?:\.\d+)?$/.test(term) &&
                parsed.bareTerms.has(term)) {
              addPosting(this.words, term + ' мм', id, weight);
            }
          }
        }
        if (inferDimensions) for (const dimension of parsed.dimensions) dimensions.add(dimension);
      };
      for (const field of primaryFields) addText(article[field], field === 'name' ? 14 : 9, field === 'name');
      addText(article.brand, 9);
      for (const field of ['specifications', 'dimensions', 'nominalLength']) {
        indexTextFields(article[field], value => addText(value, 6, true, field !== 'specifications'));
      }
      for (const [field, value] of Object.entries(article)) {
        if (handled.has(field) || metadataFields.has(field) || ignoredIdentifiers.has(field) || mediaFields.has(field)) continue;
        indexTextFields(value, text => addText(text, 3, field !== 'components' && /description|technical|attributes|measurements/i.test(field)));
      }
      addText(this.catalogs.get(article.catalogId), 4);
      for (const [field, group] of Object.entries(entityFields)) {
        const value = field === 'catalogId' ? this.catalogs.get(article.catalogId) :
          field === 'kind' ? articleKinds[article.kind] : article[field];
        if (typeof value !== 'string' || !value) continue;
        const key = group + ':' + value;
        let entity = entityCache.get(key);
        if (!entity) {
          entity = entityPostings(this.entities, group, value);
          entityCache.set(key, entity);
        }
        entity.add(id);
        if (group === 'taxonomy') for (const term of headWords(value)) typeWords.add(term);
      }
      for (const field of codeFields) {
        const code = literal(article[field]);
        if (code) addPosting(this.codes, code, id, 100);
      }
      return {
        facets: {...Object.fromEntries(facetKeys.filter(key => key !== 'dimensions')
          .map(key => [key, String(article[key] ?? '')])), dimensions},
        date: dateRank(article.updatedDate) || dateRank(article.updatedAt) || dateRank(article.createdAt),
      };
    });
    this.codeVocabulary = [...this.codes.keys()].sort();
    const headCache = new Map();
    const head = value => {
      if (!headCache.has(value)) {
        if (headCache.size >= 256) headCache.delete(headCache.keys().next().value);
        headCache.set(value, headWords(value));
      }
      return headCache.get(value);
    };
    for (const word of commonProductTypes) typeWords.add(word);
    articles.forEach((article, id) => {
      const title = head(article.name);
      const primary = title.find(word => commonProductTypes.has(word)) ??
        (typeWords.has(title[0]) && isTypeWord(title[0]) ? title[0] : undefined);
      const taxonomy = [article.subcategory, article.category, article.family].map(head)
        .map(words => words.find(word => commonProductTypes.has(word)) ??
          words.find(word => typeWords.has(word) && isTypeWord(word))).find(Boolean);
      // Adapter-verified runner dimensions also identify the product when the
      // catalog uses a series name in place of a product type.
      const verifiedType = article.nominalLength ? 'vodyach' : null;
      const type = primary || verifiedType || taxonomy;
      if (type) addPosting(this.types, type, id, 14);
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
    const capacity = 240000;
    if (result.size <= capacity) {
      while (this.expansions.size >= 32 || this.cachedPostings + result.size > capacity) {
        const oldest = this.expansions.keys().next().value;
        this.cachedPostings -= this.expansions.get(oldest).size;
        this.expansions.delete(oldest);
      }
      this.expansions.set(key, result);
      this.cachedPostings += result.size;
    }
    return result;
  }

  codeMatches(value) {
    const code = literal(value);
    const direct = this.codes.get(code);
    if (direct) return direct;
    const postings = new Map();
    if (code.length < 3) return postings;
    for (let i = lowerBound(this.codeVocabulary, code); this.codeVocabulary[i]?.startsWith(code); i++) {
      for (const id of this.codes.get(this.codeVocabulary[i]).keys()) postings.set(id, 20);
    }
    return postings;
  }

  resolveText(text) {
    const tokens = text.match(/\S+/g) ?? [];
    const conditions = [];
    const remaining = [];
    for (let start = 0; start < tokens.length;) {
      let chosen;
      for (let size = Math.min(7, tokens.length - start); size >= 1; size--) {
        const phrase = tokens.slice(start, start + size).join(' ');
        const keys = new Set([entityKey(phrase, 'maker'), entityKey(phrase, 'taxonomy')]);
        const candidates = new Map();
        for (const key of keys) {
          for (const [identity, ids] of this.entities.get(key) ?? []) candidates.set(identity, ids);
        }
        const term = size === 1 ? queryTerms(phrase)[0] : null;
        const product = term && (this.types.get(term) ?? (commonProductTypes.has(term) ? emptyPosting : null));
        if (product && (!candidates.size || commonProductTypes.has(term) &&
          [...candidates.keys()].every(key => key.startsWith('taxonomy:')))) {
          chosen = {size, ids: product, type: true};
        } else if (candidates.size === 1) {
          chosen = {size, ids: candidates.values().next().value};
        } else if (candidates.size > 1) {
          remaining.push(phrase);
          start += size;
          chosen = {size: 0};
        }
        if (chosen) break;
      }
      if (!chosen) remaining.push(tokens[start++]);
      else if (chosen.size) {
        conditions.push(chosen);
        start += chosen.size;
      }
    }
    return {text: remaining.join(' '), conditions};
  }

  search({query = '', filters = {}, mode = 'gross', sort = 'best', page = 0, pageSize = 50,
    submitted = false, favorites = null, starred = null} = {}) {
    const requestedCode = /^(?:код|code)\s*:\s*(\S+)$/iu.exec(query.trim())?.[1];
    const direct = this.codes.get(literal(requestedCode ?? query));
    const {text, excluded, prices} = readQuery(query);
    const resolved = requestedCode || direct?.size ? {text, conditions: []} : this.resolveText(text);
    const terms = queryTerms(resolved.text).map(term => /^#\d+(?:\.\d+)?$/.test(term) && Number(term.slice(1)) >= 200 ? term + ' мм' : term);
    // Keep an unfinished one- or two-digit trailing size useful while typing.
    const shortNumber = !submitted && /\s([1-9]\d?)$/.exec(query)?.[1];
    const partial = shortNumber && (resolved.conditions.length || terms.some(term => /^[a-z]+$/.test(term))) ?
      '#' + shortNumber : null;
    const required = resolved.conditions.map(condition => condition.ids);
    const forbidden = excluded.flatMap(value => {
      const negative = this.resolveText(value);
      return [...negative.conditions.map(condition => condition.ids),
        ...queryTerms(negative.conditions.some(condition => condition.type) ? value : negative.text).map(term => this.matches(term))];
    });

    const activeFacets = facetKeys.filter(key => filters[key]);
    const manualPrice = filters.min != null || filters.max != null;
    const favoriteSet = favorites == null ? null : new Set(favorites);
    const stars = sort === 'best' && starred?.length ? new Set(starred) : null;
    const counts = Object.fromEntries(facetKeys.map(key => [key, new Map()]));
    const facetTotals = Object.fromEntries(facetKeys.map(key => [key, 0]));
    const hits = [];
    const priceCounts = {eligible: 0, matched: 0};

    const lexical = terms.map(term => {
      const posting = this.matches(term, term === partial);
      if (!term.startsWith('!')) return posting;
      const codes = this.codeMatches(term.slice(1));
      return codes.size ? new Map([...posting, ...codes]) : posting;
    });
    function* ranked(ids) {
      for (const id of ids) yield [id, 0];
    }
    let candidates;
    if (direct?.size) candidates = direct;
    else if (requestedCode) candidates = this.codeMatches(requestedCode);
    else if (!terms.length && !resolved.text) {
      const smallest = required.reduce((best, ids) => !best || ids.size < best.size ? ids : best, null);
      candidates = smallest ? ranked(smallest.keys()) : this.articles.entries();
    } else {
      candidates = combinedMatches(lexical);
      if (!candidates.size && terms.length === 1 && /^[a-z0-9][a-z0-9._/-]*$/i.test(resolved.text) &&
          /\d/.test(resolved.text) && !required.length) candidates = this.codeMatches(resolved.text);
    }

    const hasRequired = required.length > 0;
    const hasExcluded = forbidden.length > 0;
    const hasPriceQuery = prices.length > 0;
    const browseAll = !resolved.text && !hasRequired;
    const collect = entries => {
      for (const [id, rank] of entries) {
        const score = browseAll ? 0 : rank;
        const article = this.articles[id];
        if ((favoriteSet && !favoriteSet.has(article.id)) ||
            (hasRequired && required.some(posting => !posting.has(id))) ||
            (hasExcluded && forbidden.some(posting => posting.has(id)))) continue;
        if (hasPriceQuery && (!article.gross.comparable || prices.some(({min, max, unit}) =>
          (min != null && article.gross.amount < min) || (max != null && article.gross.amount > max) ||
          (unit && unit !== article.unit)))) continue;

        const {facets: values, date} = this.records[id];
        let excludedFacet;
        let failures = 0;
        for (const key of activeFacets) {
          const matches = key === 'dimensions' ? values[key].has(filters[key]) : values[key] === filters[key];
          if (!matches) {
            excludedFacet = key;
            if (++failures > 1) break;
          }
        }
        if (failures > 1) continue;
        const price = article[mode];
        const pricePass = !manualPrice || (price.comparable &&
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
          hits.push({id, score, price: price.comparable ? price.amount : null, date,
            exact: Number(direct?.has(id) ?? false), favorite: Number(stars?.has(article.id) ?? false)});
        }
      }
    };
    collect(candidates);
    const canFuzz = term => /^[a-z]{4,64}$/.test(term) && !this.words.has(term);
    let approximate = false;
    if (!hits.length && !direct?.size && !requestedCode && terms.some(canFuzz) &&
        terms.every((term, i) => lexical[i].size || canFuzz(term))) {
      for (const key of facetKeys) {
        counts[key].clear();
        facetTotals[key] = 0;
      }
      priceCounts.eligible = priceCounts.matched = 0;
      collect(combinedMatches(terms.map((term, i) => canFuzz(term) ? this.matches(term, false, true) : lexical[i])));
      approximate = hits.length > 0;
    }
    hits.sort((a, b) => {
      if (sort === 'best' && a.favorite !== b.favorite) return b.favorite - a.favorite;
      if (sort === 'best' && a.exact !== b.exact) return b.exact - a.exact;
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
      total, approximate, priceQuery: prices.length > 0, page: currentPage, pageSize, priceCounts, facetTotals,
      ids: hits.slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(hit => this.articles[hit.id].id),
      facets: Object.fromEntries(facetKeys.map(key => [key, [...counts[key]].map(([value, count]) => ({
        value, count, label: key === 'catalogId' ? this.catalogs.get(value) ?? value :
          key === 'kind' ? articleKinds[value] ?? value : value,
      })).sort((a, b) => collator.compare(a.label, b.label))])),
    };
  }
}
