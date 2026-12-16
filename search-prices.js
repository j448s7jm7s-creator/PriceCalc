const storefrontId = /^(?:balkanyug|salex|neoform|lotos|gstroy-web):product:/i;
const storefrontPriceSource = /^(?:Балкан Юг|Salex|Neoform|Lotos Trading|GStroy) · (?:публична цена в EUR · неуточнен ДДС|EUR · ДДС не е посочен в картата)$/i;

export function withStorefrontVAT(article) {
  if (!storefrontId.test(article.externalId ?? '') && !storefrontPriceSource.test(article.priceSource ?? '')) return article;
  let priced = article;
  for (const [generic, gross, net] of [
    ['listPriceCents', 'listGrossPriceCents', 'listNetPriceCents'],
    ['priceCents', 'grossPriceCents', 'netPriceCents'],
    ['individualPriceCents', 'individualGrossPriceCents', 'individualNetPriceCents'],
  ]) {
    if (!validPrice(article[generic]) || validPrice(article[gross]) || validPrice(article[net])) continue;
    if (priced === article) priced = {...article};
    const amount = article[generic];
    priced[gross] = amount;
    priced[net] = Number((BigInt(amount) * 5n + 3n) / 6n);
    delete priced[generic];
  }
  return priced;
}

export function articlePrice(article, mode) {
  return typedArticlePrice(withStorefrontVAT(article), mode);
}

function typedArticlePrice(article, mode) {
  const withTax = mode === 'gross';
  const suffix = withTax ? 'Gross' : 'Net';
  const label = withTax ? 'с ДДС' : 'без ДДС';
  const choices = [
    [article['individual' + suffix + 'PriceCents'], 'Индивидуална · ' + label],
    [withTax ? article.grossPriceCents : article.netPriceCents, label],
    [article['list' + suffix + 'PriceCents'], 'Каталожна · ' + label],
  ];
  for (const [amount, description] of choices) {
    if (Number.isSafeInteger(amount) && amount >= 0) return {amount, description, comparable: amount > 0};
  }
  const unspecified = [
    [article.individualPriceCents, 'Индивидуална'],
    [article.priceCents, 'Цена'],
    [article.listPriceCents, 'Каталожна'],
  ];
  for (const [amount, description] of unspecified) {
    if (Number.isSafeInteger(amount) && amount >= 0) {
      return {amount, description: description + ' · неуточнен ДДС', comparable: false};
    }
  }
  return {amount: null, description: 'Няма цена ' + label, comparable: false};
}

export function discountBasisPoints(value) {
  const text = value.trim().replace(',', '.');
  if (!text) return null;
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(text)) throw new Error('Въведи процент от 0 до 100 с до два десетични знака.');
  const [whole, fraction = ''] = text.split('.');
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (result > 10000) throw new Error('Отстъпката трябва да е от 0 до 100%.');
  return result;
}

export const validDiscount = value => Number.isSafeInteger(value) && value >= 0 && value <= 10000;
const validPrice = value => Number.isSafeInteger(value) && value >= 0;

function scaleCents(cents, basisPoints) {
  const amount = (BigInt(cents) * BigInt(basisPoints) + 5000n) / 10000n;
  return amount <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(amount) : null;
}

function standardPrice(article, mode) {
  const net = mode === 'net';
  const direct = article[net ? 'listNetPriceCents' : 'listGrossPriceCents'];
  if (validPrice(direct)) return {amount: direct, taxed: true};
  // This adapter verifies the workbook's 20% VAT calculation on order quotes.
  if (!net && article.importKey?.startsWith('gstroy-blum-v20:') && validPrice(article.listNetPriceCents)) {
    const gross = scaleCents(article.listNetPriceCents, 12000);
    if (gross != null) return {amount: gross, taxed: true, derived: true};
  }
  const generic = article[net ? 'netPriceCents' : 'grossPriceCents'];
  if (validPrice(generic)) return {amount: generic, taxed: true};
  for (const amount of [article.listPriceCents, article.priceCents]) {
    if (validPrice(amount)) return {amount, taxed: false};
  }
  return null;
}

export function priceQuote(article, mode, catalogDiscount) {
  article = withStorefrontVAT(article);
  const official = typedArticlePrice(article, mode);
  const regular = standardPrice(article, mode);
  const tax = mode === 'gross' ? 'с ДДС' : 'без ДДС';
  const typedIndividual = article[mode === 'gross' ? 'individualGrossPriceCents' : 'individualNetPriceCents'];
  const individual = validPrice(typedIndividual) ? typedIndividual : null;
  const manual = validDiscount(article.quoteDiscountBps) ? article.quoteDiscountBps :
    validDiscount(catalogDiscount) ? catalogDiscount : null;
  const baseMatchesMode = regular && (regular.taxed || (!official.comparable && individual == null));
  if (manual != null && baseMatchesMode) {
    const amount = scaleCents(regular.amount, 10000 - manual);
    return {amount, description: 'Ориентировъчна · ' + (regular.taxed ? tax : 'неуточнен ДДС'),
      comparable: regular.taxed && amount > 0, regular, discountBps: manual, manual, estimate: true, individual};
  }

  let discountBps = null;
  if (individual != null && Number.isFinite(article.discount) && article.discount >= 0 && article.discount <= 100) {
    discountBps = Math.round(article.discount * 100);
  } else if (regular?.taxed && regular.amount > 0 && individual > 0 && individual <= regular.amount) {
    discountBps = Math.round((regular.amount - individual) / regular.amount * 10000);
  }
  if (regular?.taxed && regular.derived && official.amount == null) {
    return {amount: regular.amount, description: 'Редовна · ' + tax, comparable: regular.amount > 0,
      regular, discountBps, manual, individual, estimate: false};
  }
  const description = regular && regular.amount === official.amount && individual == null &&
    !official.description.startsWith('Индивидуална') ? 'Редовна · ' + (regular.taxed ? tax : 'неуточнен ДДС') : official.description;
  return {...official, description, regular, discountBps, manual, individual, estimate: false};
}
