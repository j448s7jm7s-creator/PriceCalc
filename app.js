import {originalKSHPDF} from './ksh-pdf-links.js';
import {deleteCatalog, readWorkspace, saveArticleFavorite, saveQuoteDiscount, saveRecord, saveSetting, saveTheme} from './db.js';
import {articleFields, eurosToCents, priceFields} from './import-model.js';
import {describeKind, previewPrices, setupImport} from './import-ui.js';

import {createSearch} from './search-ui.js';
import {fold as foldSearchText} from './search-index.js';
import {discountBasisPoints, priceQuote, validDiscount, withStorefrontVAT} from './search-prices.js';
import {createComparisonUI} from './comparison-ui.js';
import {moventoNominalLength} from './movento-dimensions.js';
import {createStatisticsUI} from './statistics-ui.js';
import {createJSONUI} from './portable-ui.js';
import {renderImage, safeURL} from './portable-safety.js';
import {backupSettings} from './backup-ui.js';
import {setupUpdates} from './update-ui.js';

const screens = {
  search: 'Търсене',
  catalogs: 'Каталози',
  comparisons: 'Сравнения',
  statistics: 'Статистики',
  settings: 'Настройки',
};
const screen = document.querySelector('#screen');
const notice = document.querySelector('#notice');
const dialog = document.querySelector('#editor');
const form = document.querySelector('#record-form');
const formError = document.querySelector('#form-error');
const offline = document.querySelector('#offline');
const currency = new Intl.NumberFormat('bg-BG', {style: 'currency', currency: 'EUR'});
let state;
let catalogId;
let renderedRoute;
let renderGeneration = 0;
const scrollPositions = new Map();
const catalogPages = new Map();
let catalogQuery = '';

function catalogRoute(id) {
  return '#catalogs' + (id ? '/' + encodeURIComponent(id) : '');
}

function goToCatalog(id) {
  const route = catalogRoute(id);
  if (location.hash === route) render();
  else location.hash = route;
}
let edit;
let cached = false;
const extraFields = document.querySelector('#extra-fields');
const articleScreen = document.querySelector('#article-screen');
const articleDetails = document.querySelector('#article-details');
const articleBack = document.querySelector('#article-back');
let articleOrigin;
let articleRoute;
const editors = new Map();
for (const [field, label] of Object.entries({...articleFields, ...priceFields})) {
  if (field === 'priceCents') continue;
  const wrapper = document.createElement('label');
  wrapper.textContent = label;
  const input = document.createElement('input');
  if (Object.hasOwn(priceFields, field) || field === 'discount') input.inputMode = 'decimal';
  wrapper.append(input);
  extraFields.append(wrapper);
  editors.set(field, input);
}

const openImport = setupImport({
  getCatalogs: () => state?.catalogs ?? [],
  async onComplete(result) {
    state = await readWorkspace();
    goToCatalog(result.id);
    notice.textContent = 'Импортът е записан · нови ' + result.created +
      ' · обновени ' + result.updated + ' · без промяна ' + result.unchanged;
    notice.hidden = false;
  },
});

function node(tag, className = '', content = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = content;
  return element;
}

function icon(name) {
  const element = node('span', 'icon ' + name, name === 'settings' ? '⚙︎' : '');
  element.setAttribute('aria-hidden', 'true');
  return element;
}

function button(label, action, className = '') {
  const element = node('button', className, label);
  element.type = 'button';
  element.addEventListener('click', action);
  return element;
}

function intro(title, subtitle, action, target = screen) {
  const heading = node('h1', '', title);
  heading.id = 'heading';
  const header = node('div', 'page-heading');
  const copy = node('div');
  copy.append(heading);
  if (subtitle) copy.append(node('p', 'muted', subtitle));
  header.append(copy);
  if (action) header.append(action);
  target.append(header);
}

function empty(symbol, title, copy, action) {
  const panel = node('div', 'empty panel');
  const badge = node('div', 'empty-icon');
  badge.append(icon(symbol));
  panel.append(badge, node('h2', '', title), node('p', 'muted', copy));
  if (action) panel.append(action);
  return panel;
}

function actionLink(label, route) {
  const link = node('a', 'button', label);
  link.href = '#' + route;
  return link;
}

function supplierPhotoURL(article, image) {
  if (image?.kind !== 'external') return '';
  try {
    const url = new URL(safeURL(image.url));
    if (url.protocol !== 'https:' || url.port || url.search || url.hash ||
        !/\.(?:jpe?g|png|webp|gif)$/i.test(url.pathname)) return '';
    const supplier = article.supplier?.trim().toLocaleLowerCase('bg');
    const identity = /^(salex|balkanyug|neoform|lotos|gstroy-web):product:(\d+)$/.exec(article.externalId ?? '');
    const fromSalex = identity ? identity[1] === 'salex' : supplier === 'salex';
    if (fromSalex && url.hostname === 'salex.bg' && /^\/tools-[^/]+\/[^/]+$/.test(url.pathname)) {
      return url.href;
    }
    const fromNeoform = identity ? identity[1] === 'neoform' : supplier === 'neoform';
    if (fromNeoform && url.hostname === 'neoform.bg' && /^\/media\/cache\/(?:[^/]+\/)+[^/]+$/.test(url.pathname)) {
      return url.href;
    }
    if (identity?.[1] === 'lotos' && url.hostname === 'lotostrading.com' &&
        /^\/image\/cache\/catalog(?:\/[^/]+)+$/.test(url.pathname)) return url.href;
    if (identity?.[1] === 'gstroy-web' && url.hostname === 'assets.gstroy.bg' &&
        /^\/media\/filer_public[^/]*(?:\/[^/]+)+$/.test(url.pathname)) return url.href;
    const balkanProduct = /^\/api\/uploads\/shop\/products\/(\d+)\/[^/]+$/.exec(url.pathname);
    if (url.hostname === 'balkanyug.bg' && balkanProduct &&
        (identity ? identity[1] === 'balkanyug' && identity[2] === balkanProduct[1] : supplier === 'балкан юг')) {
      return url.href;
    }
  } catch { /* malformed legacy URL */ }
  return '';
}

const pendingFavorites = new Set();

function updateFavoriteButton(control, favorite, name) {
  control.textContent = favorite ? '★' : '☆';
  control.setAttribute('aria-label', 'Любим артикул · ' + name);
  control.setAttribute('aria-pressed', String(favorite));
  control.title = favorite ? 'Премахни от любими' : 'Добави в любими';
}

function favoriteButton(article) {
  const {id, name} = article;
  const control = button('', async () => {
    if (pendingFavorites.has(id)) return;
    const favorite = control.getAttribute('aria-pressed') !== 'true';
    pendingFavorites.add(id);
    control.disabled = true;
    const twins = () => document.querySelectorAll('[data-favorite-article="' + CSS.escape(id) + '"]');
    try {
      await saveArticleFavorite(id, favorite);
      article.favorite = favorite;
      const current = state.articles.find(item => item.id === id);
      if (current) current.favorite = favorite;
      for (const twin of twins()) updateFavoriteButton(twin, favorite, name);
      search.refreshFavorites();
    } catch (error) {
      reportError(error);
    } finally {
      pendingFavorites.delete(id);
      control.disabled = false;
      for (const twin of twins()) twin.disabled = false;
    }
  }, 'favorite-article');
  control.dataset.favoriteArticle = id;
  control.disabled = pendingFavorites.has(id);
  updateFavoriteButton(control, article.favorite === true, name);
  return control;
}

function renderArticleDetails(article) {
  const panel = articleDetails;
  const title = node('h1', '', article.name);
  title.tabIndex = -1;
  title.id = 'details-title';
  const heading = node('div', 'article-favorite-heading');
  heading.append(title, favoriteButton(article));
  panel.replaceChildren(heading, node('p', 'muted', describeKind(article.kind)));
  const properties = {
    family: 'Продуктова група', articleNumber: 'Артикулен номер', manufacturerCode: 'Blum Stock Code',
    manufacturerInd: 'Blum IND', externalId: 'Nomenclature ID', ...articleFields,
  };
  const fields = {...article, articleNumber: article.code};
  for (const [key, label] of Object.entries(properties)) {
    if (fields[key] != null && fields[key] !== '' && !Array.isArray(fields[key])) panel.append(node('p', '', label + ' · ' + fields[key]));
  }
  const catalog = state.catalogs.find(item => item.id === article.catalogId);
  if (catalog) panel.append(node('p', 'muted', 'Каталог · ' + catalog.name));
  const latest = article.pricesUpdatedAt ?? article.updatedAt;
  if (latest) panel.append(node('p', 'muted', 'Последна актуализация · ' + new Date(latest).toLocaleDateString('bg-BG')));
  const pricing = node('div', 'article-quote');
  pricing.append(renderQuote(article, catalog),
    button('Отстъпка за артикула', () => openDiscount(article, catalog), 'secondary'));
  panel.append(pricing);
  const nominalLength = moventoNominalLength(article);
  if (nominalLength) {
    const source = node('a', 'movento-source', 'Таблица на Blum');
    source.href = 'https://publications.blum.com/2026/catalogue/en/420/';
    source.target = '_blank';
    source.rel = 'noopener noreferrer';
    const detail = node('p', '', 'Номинална дължина · ' + nominalLength + ' · ');
    detail.append(source);
    panel.append(detail);
  }
  const prices = previewPrices(article);
  if (prices) panel.append(node('p', 'pricing-details', prices));
  if (article.priceSource) {
    const source = withStorefrontVAT(article) !== article ?
      article.priceSource.replace(/ · (?:неуточнен ДДС|ДДС не е посочен в картата)$/, ' · приета с ДДС') : article.priceSource;
    panel.append(node('p', 'muted', 'Източник на цената · ' + source));
  }
  if (article.grossPriceCalculated) panel.append(node('p', 'muted', 'Клиентската цена с ДДС е изчислена с 20%.'));
  if (article.quoteQuantity > 0) panel.append(node('p', 'muted', 'Количество във формуляра · ' + article.quoteQuantity));
  if (article.volumeRule) panel.append(node('p', '', 'Обемна отстъпка · ' +
    (article.volumeRule.rate * 100).toLocaleString('bg-BG') + '% от ' + article.volumeRule.threshold + ' бр.'));
  if (article.breakdownNetPriceCents != null) panel.append(node('p', '', 'Сбор на компонентите без ДДС · ' +
    currency.format(article.breakdownNetPriceCents / 100)));
  if (article.components?.length) {
    panel.append(node('h3', '', 'Компоненти'));
    const list = node('ul', 'panel records');
    for (const component of article.components) {
      const row = node('li');
      const information = node('div', 'record-title');
      information.append(node('strong', '', component.name ?? component.code),
        node('small', 'muted', [component.orderCode || component.code, component.quantity + ' бр.'].join(' · ')));
      row.append(information);
      const partPrices = [];
      for (const [field, label] of [['listNetPriceCents', 'Каталожна без ДДС'],
        ['individualNetPriceCents', 'Индивидуална без ДДС'], ['lineNetPriceCents', 'За количеството без ДДС']]) {
        if (component[field] != null) partPrices.push(label + ' ' + currency.format(component[field] / 100));
      }
      if (partPrices.length) information.append(node('small', 'muted', partPrices.join(' · ')));
      list.append(row);
    }
    panel.append(list);
  }
  if (Array.isArray(article.images)) {
    for (const image of article.images) {
      const figure = node('figure', 'stat-image');
      try {
        renderImage(figure, image, article.name, Boolean(supplierPhotoURL(article, image)));
        panel.append(figure);
      } catch { /* legacy image data */ }
    }
  }
  const addresses = Array.isArray(article.links) ? [...article.links] : [];
  const identity = /^balkanyug:product:(\d+)$/.exec(article.externalId ?? '');
  const isBalkanProduct = address => {
    try {
      const url = new URL(safeURL(address));
      return url.origin === 'https://balkanyug.bg' &&
        /^\/(?:bg\/)?product\/(\d+)-[^/]+\/$/.exec(url.pathname)?.[1] === identity?.[1] && Boolean(identity);
    } catch { return false; }
  };
  if (identity && !addresses.some(isBalkanProduct)) {
    const sourceLink = state.articles
      .filter(item => item.externalId === article.externalId && Array.isArray(item.links))
      .flatMap(item => item.links).find(isBalkanProduct);
    if (sourceLink) addresses.unshift(sourceLink);
  }
  for (const address of addresses) {
    try {
      const href = safeURL(address);
      const url = new URL(href);
      const neoform = url.origin === 'https://neoform.bg' && /^\/bg\/[^/]+\/p\d+\.html$/.test(url.pathname);
      const lotos = article.externalId?.startsWith('lotos:product:') && url.origin === 'https://lotostrading.com' &&
        /^\/bg\/[^/]+$/.test(url.pathname);
      const gstroy = url.origin === 'https://gstroy.bg' && /^\/product\/\d+-[^/]+\/?$/.test(url.pathname);
      const label = isBalkanProduct(address) ? 'Отвори в Балкан Юг' : neoform ? 'Отвори в Neoform' :
        lotos ? 'Отвори в Lotos Trading' : gstroy ? 'Отвори в GStroy' : address;
      const link = node('a', 'external-document-link', label);
      link.href = href;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      panel.append(link, node('small', 'muted', 'Външен линк'));
    } catch { panel.append(node('p', 'muted', address)); }
  }
  jsonExchange.actions(panel, () => ({type: 'article', record: article, catalog}), {catalogId: article.catalogId});
}

function articleList(articles, editable) {
  const pageSize = 50;
  const id = catalogId;
  let page = Math.min(catalogPages.get(id) ?? 0, Math.max(0, Math.ceil(articles.length / pageSize) - 1));
  const panel = node('div');
  const controls = node('div', 'pagination');
  const selection = node('div', 'selection-bar');
  const selectionLabel = node('span');
  const updateSelection = () => {
    selectionLabel.textContent = 'Маркирани · ' + marked.size;
    selection.hidden = !marked.size;
  };
  selection.append(selectionLabel,
    button('Добави към сравнение', addMarked),
    button('Изчисти маркираните', () => {
      marked.clear();
      for (const checkbox of panel.querySelectorAll('input[type="checkbox"]')) checkbox.checked = false;
      updateSelection();
    }, 'back'));
  const selectionOptions = {
    selected: marked,
    select(id, checked) {
      if (checked) marked.add(id);
      else marked.delete(id);
      updateSelection();
    },
  };
  const renderPage = () => {
    catalogPages.set(id, page);
    const list = articlePage(articles.slice(page * pageSize, (page + 1) * pageSize), editable, selectionOptions);
    updateSelection();
    panel.replaceChildren(selection, list);
    if (articles.length <= pageSize) return;
    previous.disabled = page === 0;
    next.disabled = (page + 1) * pageSize >= articles.length;
    index.textContent = (page * pageSize + 1) + '–' + Math.min((page + 1) * pageSize, articles.length) + ' от ' + articles.length;
    panel.append(controls);
  };
  const previous = button('← Предишни', () => { page--; renderPage(); }, 'secondary');
  const next = button('Следващи →', () => { page++; renderPage(); }, 'secondary');
  const index = node('span', 'muted');
  controls.append(previous, index, next);
  renderPage();
  return panel;
}

const eur = cents => currency.format(cents / 100);
const discountFormat = new Intl.NumberFormat('bg-BG', {style: 'percent', maximumFractionDigits: 2});

function renderQuote(article, catalog, mode = state.priceMode, showUnit = false) {
  const price = priceQuote(article, mode, catalog?.quoteDiscountBps);
  const value = node('div', 'record-price quote-price');
  if (price.regular && (price.regular.amount !== price.amount || price.discountBps != null)) {
    const regular = 'Редовна ' + eur(price.regular.amount) + (price.regular.taxed ? '' : ' · неуточнен ДДС');
    value.append(node('small', 'muted quote-regular', regular));
  }
  if (price.discountBps != null) {
    value.append(node('small', 'quote-discount', 'Отстъпка ' + discountFormat.format(price.discountBps / 10000)));
  }
  if (price.amount === 0) {
    value.append(node('strong', 'price-inactive', 'Нулева цена'), node('small', 'muted', price.description));
  } else if (price.amount == null) {
    value.append(node('small', 'muted price-inactive', price.description));
  } else {
    const descriptionClass = price.description === 'Редовна · с ДДС' ? 'muted quote-gross-regular' : 'muted';
    value.append(node('strong', 'price', eur(price.amount) + (article.unit && (showUnit || article.unit === 'бр.') ? ' / ' + article.unit : '')),
      node('small', descriptionClass, price.description));
  }
  if (price.estimate && price.individual != null) {
    value.append(node('small', 'muted quote-official', 'Официална индивидуална ' + eur(price.individual)));
  } else if (price.manual != null && !price.estimate) {
    value.append(node('small', 'muted', 'Няма редовна цена за преизчисляване'));
  }
  return value;
}

function openDiscount(article, catalog) {
  const target = article ?? catalog;
  const dialog = node('dialog', 'comparison-dialog discount-dialog');
  dialog.setAttribute('aria-labelledby', 'discount-title');
  const form = node('form');
  const heading = node('h2', '', article ? 'Отстъпка за артикула' : 'Отстъпка за каталога');
  heading.id = 'discount-title';
  const label = node('label', '', 'Ориентировъчна отстъпка (%)');
  const input = node('input');
  input.inputMode = 'decimal';
  input.maxLength = 6;
  input.setAttribute('aria-label', 'Ориентировъчна отстъпка (%)');
  input.value = validDiscount(target.quoteDiscountBps) ? (target.quoteDiscountBps / 100).toLocaleString('bg-BG') : '';
  label.append(input);
  const explanation = article ? 'Празно поле използва отстъпката на каталога. Нула отменя отстъпката на каталога за този артикул.' :
    'Важи за артикулите без собствена ориентировъчна отстъпка. Празно поле премахва отстъпката на каталога.';
  const preview = node('div', 'discount-preview');
  const error = node('p', 'notice');
  error.setAttribute('role', 'alert');
  const actions = node('div', 'actions');
  const save = node('button', '', 'Запази отстъпката');
  save.type = 'submit';
  let committing = false;
  actions.append(button('Отказ', () => { if (!committing) dialog.close(); }, 'secondary'), save);
  form.append(heading, node('p', 'muted', target.name), label, node('small', 'muted', explanation), preview, error, actions);
  dialog.append(form);
  const example = article ?? state.articles.find(item => item.catalogId === catalog.id &&
    !validDiscount(item.quoteDiscountBps) && priceQuote(item, state.priceMode).regular?.taxed);
  preview.hidden = !example;
  function refreshPreview() {
    try {
      const rate = discountBasisPoints(input.value);
      error.hidden = true;
      save.disabled = false;
      if (example) {
        const sample = article ? {...example, quoteDiscountBps: rate} : example;
        const scope = article ? catalog : {...catalog, quoteDiscountBps: rate};
        preview.replaceChildren(node('span', 'muted', article ? 'Преглед' : 'Пример · ' + example.name),
          renderQuote(sample, scope));
      }
    } catch (problem) {
      preview.replaceChildren();
      error.textContent = problem.message;
      error.hidden = false;
      save.disabled = true;
    }
  }
  input.addEventListener('input', refreshPreview);
  dialog.addEventListener('cancel', event => { if (committing) event.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove(), {once: true});
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (save.disabled || committing) return;
    committing = true;
    input.disabled = save.disabled = true;
    try {
      await saveQuoteDiscount(article ? 'articles' : 'catalogs', target.id, discountBasisPoints(input.value));
      state = await readWorkspace();
      dialog.close();
      render();
    } catch (problem) {
      error.textContent = problem.message;
      error.hidden = false;
      input.disabled = save.disabled = false;
    } finally {
      committing = false;
    }
  });
  document.body.append(dialog);
  refreshPreview();
  dialog.showModal();
}

function articlePage(articles, editable, searchOptions) {
  const list = node('ul', 'panel records');
  for (const article of articles) {
    const row = node('li');
    const copy = node('div', 'record-title');
    const catalog = state.catalogs.find(item => item.id === article.catalogId);
    const specifications = [article.specifications, article.dimensions || moventoNominalLength(article)]
      .filter(Boolean).join(' · ');
    const details = [article.kind && describeKind(article.kind), editable ? '' : catalog?.name]
      .filter(Boolean).join(' · ');
    if (searchOptions) {
      const pick = node('input', 'pick-article');
      pick.type = 'checkbox';
      pick.checked = searchOptions.selected.has(article.id);
      pick.setAttribute('aria-label', 'Маркирай ' + article.name);
      pick.addEventListener('change', () => searchOptions.select(article.id, pick.checked));
      row.append(pick);
      if (!editable) row.classList.add('search-row');
      else row.classList.add('catalog-selection-row');
    }
    const open = button(article.name, () => openArticle(article, open), 'record-link');
    const photo = Array.isArray(article.images) && article.images.map(image => supplierPhotoURL(article, image)).find(Boolean);
    if (photo) {
      const thumbnail = node('img', 'article-thumbnail');
      thumbnail.alt = '';
      thumbnail.loading = 'lazy';
      thumbnail.decoding = 'async';
      thumbnail.referrerPolicy = 'no-referrer';
      thumbnail.addEventListener('error', () => thumbnail.remove(), {once: true});
      thumbnail.src = photo;
      open.prepend(thumbnail);
    }
    const heading = node('div', 'article-favorite-heading');
    heading.append(open, favoriteButton(article));
    copy.append(heading);
    if (specifications || article.subcategory) copy.append(node('small', 'muted row-spec', specifications || article.subcategory));
    if (details) copy.append(node('small', 'muted row-meta', details));
    row.append(copy);
    row.append(renderQuote(article, catalog, state.priceMode, searchOptions?.priceQuery));
    if (editable) row.append(button('Редактирай', () => openEditor('articles', article), 'secondary catalog-edit-article'));
    list.append(row);
  }
  return list;
}

const jsonExchange = createJSONUI({
  node, button, notify,
  async onImport(saved) {
    state = await readWorkspace();
    const first = saved[0];
    const route = first.type === 'comparison' ? '#comparisons/' + first.id :
      first.type === 'statistic' ? '#statistics/' + first.id : catalogRoute(first.catalogId ?? first.id);
    if (location.hash === route) render();
    else location.hash = route;
    notify('Импортирани документи · ' + saved.length);
  },
});
const statisticsUI = createStatisticsUI({
  node, button, intro, refresh: render, notify, jsonActions: jsonExchange.actions,
});

function notify(message) {
  notice.textContent = message;
  notice.hidden = false;
}

const marked = new Set();
const comparisons = createComparisonUI({
  node, button, intro, refresh: render, getMode: () => state.priceMode, notify, jsonActions: jsonExchange.actions,
});

function addMarked() {
  const articles = new Map(state.articles.map(article => [article.id, article]));
  return comparisons.addFromCatalog([...marked].map(id => articles.get(id)).filter(Boolean));
}

let searchRowObserver;

function showVirtualSearchRows(container, articles, options) {
  const panel = node('div', 'search-virtual-list');
  const chunks = new Map();
  const chunkSize = 10;
  for (let start = 0; start < articles.length; start += chunkSize) {
    const rows = articles.slice(start, start + chunkSize);
    const placeholder = node('div', 'search-row-window');
    placeholder.style.minHeight = rows.length * 82 + 'px';
    chunks.set(placeholder, rows);
    panel.append(placeholder);
  }
  container.replaceChildren(panel);
  const mount = target => {
    if (target.firstChild) return;
    target.append(articlePage(chunks.get(target), false, options));
    target.style.minHeight = '';
  };
  if (!('IntersectionObserver' in window)) {
    for (const target of chunks.keys()) mount(target);
    return;
  }
  mount(panel.firstChild);
  searchRowObserver = new IntersectionObserver((entries, observer) => {
    if (!panel.isConnected) {
      observer.disconnect();
      return;
    }
    if (!panel.getClientRects().length) return;
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) mount(target);
      else if (target.firstChild && !target.contains(document.activeElement)) {
        const height = target.getBoundingClientRect().height;
        if (height <= 0) continue;
        target.style.minHeight = height + 'px';
        target.replaceChildren();
      }
    }
  }, {rootMargin: '400px 0px'});
  for (const target of chunks.keys()) searchRowObserver.observe(target);
}

const search = createSearch({
  node, button, icon, selected: marked, addSelected: addMarked,
  recent: () => state.recentSearches,
  favoriteIds: () => state.articles.filter(article => article.favorite === true).map(article => article.id),
  saveRecent(value) {
    state.recentSearches = value;
    saveSetting('recentSearches', value).catch(reportError);
  },
  getMode: () => state.priceMode,
  onError: message => reportError(new Error(message)),
  showResults(container, articles, options) {
    searchRowObserver?.disconnect();
    if (options.resultCount > 50 && articles.length > 10) {
      showVirtualSearchRows(container, articles, options);
      return;
    }
    let list;
    if (articles.length) list = articlePage(articles, false, options);
    else if (!state.articles.length) list = empty('catalogs', 'Все още няма артикули',
      'Създай каталог и добави първия си артикул.', actionLink('Към каталозите', 'catalogs'));
    else if (!options.searchableCount) list = empty('catalogs', 'Няма артикули в активни каталози',
      'Активирай каталог, за да включиш артикулите му в търсенето.', actionLink('Към каталозите', 'catalogs'));
    else if (options.favoritesOnly) list = empty('search', 'Няма съвпадащи любими артикули',
      'Добави артикул със звездата или промени търсенето.');
    else list = empty('search', 'Няма съвпадения', options.filtered ?
      'Промени търсенето или филтрите.' : 'Провери наименованието, размера или кода.');
    container.replaceChildren(list);
  },
});

function renderSearch(ready) {
  intro('Търсене в каталозите', 'Търси по име, характеристика, размер или код.');
  search.render(screen, state, ready);
}

async function confirmCatalogDeletion(catalog) {
  if (!window.confirm('Да изтрия ли „' + catalog.name + '“ и всички негови артикули? Запазените сравнения остават достъпни.')) return;
  try {
    await deleteCatalog(catalog.id);
    state = await readWorkspace();
    scrollPositions.delete(catalogRoute(catalog.id));
    catalogPages.delete(catalog.id);
    if (catalogId === catalog.id) goToCatalog();
    else render();
    notify('Каталогът е изтрит.');
  } catch (error) {
    reportError(error);
  }
}

const catalogSupplierNames = new Map([
  ['gstroy', 'GStroy'], ['salex', 'Salex'], ['салекс', 'Salex'],
  ['балкан юг', 'Балкан Юг'], ['balkanyug', 'Балкан Юг'],
  ['neoform', 'Neoform'], ['lotos', 'Lotos'], ['prodes', 'Prodes'], ['ksh', 'KSH'],
]);

function catalogHeading(name, suppliers = new Map()) {
  const cleanName = name.trim();
  const parts = cleanName.split(/\s+[-–—·]\s+/);
  const knownSupplier = part => {
    const key = part?.toLocaleLowerCase('bg');
    return catalogSupplierNames.get(key) ?? suppliers.get(key);
  };
  if (parts.length > 1 && knownSupplier(parts[0])) {
    return {supplier: knownSupplier(parts[0]), title: cleanName.slice(parts[0].length).replace(/^\s+[-–—·]\s+/, '')};
  }
  if (parts.length > 1 && knownSupplier(parts.at(-1))) {
    return {supplier: knownSupplier(parts.at(-1)), title: cleanName.slice(0, -parts.at(-1).length).replace(/\s+[-–—·]\s+$/, '')};
  }
  const supplier = suppliers.size === 1 ? knownSupplier(suppliers.keys().next().value) : null;
  return {supplier, title: name};
}

function catalogAction(label, glyph, action) {
  const control = button('', action, 'catalog-action');
  control.title = label;
  control.setAttribute('aria-label', label);
  const symbol = node('span', '', glyph);
  symbol.setAttribute('aria-hidden', 'true');
  control.append(symbol);
  return control;
}

const kshSite = {name: 'KSH', url: 'https://obkov.com/index.php'};

function renderSupplierSites() {
  const section = node('section');
  section.append(node('h2', 'section-title', 'Сайтове на доставчици'));
  const list = node('ul', 'panel records');
  section.append(list);
  const sites = Array.isArray(state.supplierSites) ? state.supplierSites : [];
  async function saveSites(updated) {
    await saveSetting('supplierSites', updated);
    state = await readWorkspace();
    if (location.hash === '#catalogs') render();
  }
  for (const site of [kshSite, ...sites]) {
    if (typeof site?.name !== 'string') continue;
    let url;
    try { url = safeURL(site.url); } catch { continue; }
    const row = node('li');
    const link = node('a', 'external-document-link record-title', site.name);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    row.append(link);
    if (site !== kshSite) {
      const remove = button('Премахни', async () => {
        remove.disabled = true;
        try { await saveSites(sites.filter(item => item !== site)); }
        catch (error) { reportError(error); remove.disabled = false; }
      }, 'secondary');
      remove.setAttribute('aria-label', 'Премахни ' + site.name);
      row.append(remove);
    }
    list.append(row);
  }
  const row = node('li');
  row.append(button('+ Добави сайт', () => {
    const dialog = node('dialog');
    const form = node('form');
    const name = node('input');
    const address = node('input');
    name.required = address.required = true;
    name.maxLength = 100;
    address.type = 'url';
    address.maxLength = 2048;
    address.placeholder = 'https://';
    const nameLabel = node('label', '', 'Име');
    nameLabel.append(name);
    const addressLabel = node('label', '', 'Уеб адрес');
    addressLabel.append(address);
    const status = node('p', 'muted');
    status.setAttribute('role', 'status');
    const actions = node('div', 'actions');
    const cancel = button('Отказ', () => dialog.close(), 'secondary');
    const submit = node('button', '', 'Запази');
    submit.type = 'submit';
    actions.append(cancel, submit);
    form.append(node('h2', '', 'Добави сайт'), nameLabel, addressLabel, status, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const label = name.value.trim();
        if (!label) throw new Error('Въведи име на доставчика.');
        const url = safeURL(address.value.trim());
        if ([kshSite, ...sites].some(site => site?.url === url)) throw new Error('Този адрес вече е добавен.');
        await saveSites([...sites, {name: label, url}]);
        dialog.close();
      } catch (error) { status.textContent = error.message; }
      finally { submit.disabled = false; }
    });
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    dialog.setAttribute('aria-label', 'Добави сайт');
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
  }, 'secondary'));
  list.append(row);
  screen.append(section);
}

function catalogActivityButton(catalog, compact = false) {
  const inactive = catalog.inactive === true;
  const label = inactive ? 'Активирай' : 'Деактивирай';
  const control = button(compact ? label : label + ' каталога', async () => {
    control.disabled = true;
    try {
      await saveRecord('catalogs', {inactive: !inactive}, catalog.id);
      state = await readWorkspace();
      render();
    } catch (error) {
      reportError(error);
      control.disabled = false;
    }
  }, compact ? 'secondary catalog-activity' : 'secondary');
  control.setAttribute('aria-label', label + ' „' + catalog.name + '“');
  return control;
}

function renderCatalogs() {
  const catalog = state.catalogs.find(item => item.id === catalogId);
  if (catalog) {
    screen.append(button('← Всички каталози', () => goToCatalog(), 'back'));
    const articles = state.articles.filter(item => item.catalogId === catalog.id);
    const actions = node('div', 'actions');
    actions.append(button('Импорт', () => openImport(catalog.id), 'secondary'),
      button('Отстъпка за каталога', () => openDiscount(null, catalog), 'secondary'),
      catalogActivityButton(catalog),
      button('Изтрий каталога', () => confirmCatalogDeletion(catalog), 'secondary'),
      button('+ Нов артикул', () => openEditor('articles')));
    const originalPDF = originalKSHPDF(catalog, articles);
    if (originalPDF) {
      const link = node('a', 'button secondary', 'Отвори оригиналния PDF');
      link.href = originalPDF;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      actions.prepend(link);
    }
    jsonExchange.actions(actions, () => ({type: 'catalog', record: catalog, articles}), {catalogId: catalog.id});
    const latest = catalog.pricesUpdatedAt ?? (catalog.importSource ?
      articles.reduce((date, article) => (article.updatedAt ?? '') > date ? article.updatedAt : date, '') : null);
    const description = [articles.length + ' артикула',
      latest && 'Последна актуализация ' + new Date(latest).toLocaleDateString('bg-BG'),
      validDiscount(catalog.quoteDiscountBps) && 'Ориентировъчна отстъпка ' +
        discountFormat.format(catalog.quoteDiscountBps / 10000)].filter(Boolean).join(' · ');
    intro(catalog.name, description, actions);
    if (catalog.inactive === true) screen.append(node('p', 'notice', 'Неактивен каталог · артикулите са скрити от общото търсене.'));
    screen.append(articles.length ? articleList(articles, true) :
      empty('catalogs', 'Каталогът е празен', 'Добави артикул, за да го намираш в общото търсене.'));
    return;
  }
  const actions = node('div', 'actions');
  actions.append(button('Импорт', () => openImport(), 'secondary'),
    button('Импортирай PDF от KSH', jsonExchange.openKSHPDF, 'secondary'),
    button('+ Нов каталог', () => openEditor('catalogs')));
  jsonExchange.actions(actions, null);
  intro('Каталози', 'Организирай артикулите си в отделни ценови каталози.', actions);
  renderSupplierSites();
  if (!state.catalogs.length) {
    screen.append(empty('catalogs', 'Все още няма каталози', 'Започни с каталог за доставчик или група артикули.'));
    return;
  }
  const list = node('ul', 'panel records catalog-list');
  const summaries = new Map();
  for (const article of state.articles) {
    if (!summaries.has(article.catalogId)) summaries.set(article.catalogId, {count: 0, suppliers: new Map()});
    const summary = summaries.get(article.catalogId);
    summary.count++;
    const supplier = article.supplier?.trim();
    if (supplier) summary.suppliers.set(supplier.toLocaleLowerCase('bg'), supplier);
  }
  const searchableRows = [];
  for (const item of [...state.catalogs].sort((a, b) => a.name.localeCompare(b.name, 'bg'))) {
    const row = node('li', 'catalog-row');
    const summary = summaries.get(item.id);
    const {supplier, title} = catalogHeading(item.name, summary?.suppliers);
    const label = button('', () => goToCatalog(item.id), 'record-link catalog-open');
    label.setAttribute('aria-label', item.name);
    const meta = node('span', 'catalog-meta');
    if (supplier) {
      const badge = node('span', 'catalog-supplier', supplier);
      let hue = 0;
      for (const char of supplier.toLocaleLowerCase('bg')) hue = (hue * 31 + char.codePointAt(0)) % 360;
      badge.style.setProperty('--supplier-hue', hue);
      meta.append(badge);
    }
    const count = summary?.count ?? 0;
    meta.append(node('span', 'catalog-count', count + (count === 1 ? ' артикул' : ' артикула')));
    if (item.inactive === true) meta.append(node('span', 'catalog-inactive', 'Неактивен'));
    label.append(node('span', 'catalog-name', title), meta);
    const controls = node('div', 'catalog-actions');
    controls.append(
      catalogActivityButton(item, true),
      catalogAction('Преименувай', '✎', () => openEditor('catalogs', item)),
      catalogAction('Изтрий каталога', '🗑︎', () => confirmCatalogDeletion(item)),
    );
    row.append(label, controls);
    list.append(row);
    searchableRows.push({row, text: foldSearchText([item.name, supplier, ...(summary?.suppliers.values() ?? [])].join(' '))});
  }

  const field = node('form', 'search-field panel');
  field.setAttribute('role', 'search');
  field.setAttribute('aria-label', 'Търсене в каталозите');
  field.autocomplete = 'off';
  const input = node('input');
  input.type = 'search';
  input.name = 'catalog-search-query';
  input.autocomplete = 'off';
  input.setAttribute('autocorrect', 'off');
  input.setAttribute('autocapitalize', 'none');
  input.setAttribute('enterkeyhint', 'search');
  input.spellcheck = false;
  input.maxLength = 200;
  input.placeholder = 'Име на каталог или доставчик';
  input.setAttribute('aria-label', 'Търси каталог');
  input.value = catalogQuery;
  const clear = button('×', () => {
    input.value = '';
    filterCatalogs();
    input.focus();
  }, 'clear-search');
  clear.setAttribute('aria-label', 'Изчисти търсенето на каталози');
  field.append(icon('search'), input, clear);
  const count = node('p', 'muted catalog-search-count');
  count.setAttribute('role', 'status');
  function filterCatalogs() {
    catalogQuery = input.value;
    const terms = foldSearchText(catalogQuery).match(/[a-z0-9]+/g) ?? [];
    let visible = 0;
    for (const {row, text} of searchableRows) {
      row.hidden = !terms.every(term => text.includes(term));
      if (!row.hidden) visible++;
    }
    clear.hidden = !catalogQuery;
    list.hidden = visible === 0;
    count.hidden = !catalogQuery.trim();
    count.textContent = visible === 0 ? 'Няма съвпадащи каталози.' : 'Каталози · ' + visible + ' от ' + searchableRows.length;
  }
  input.addEventListener('input', filterCatalogs);
  field.addEventListener('submit', event => event.preventDefault());
  screen.append(field, count, list);
  filterCatalogs();
}

function renderSettings() {
  intro('Настройки', 'Външен вид, валута и локално съхранение.');
  const panel = node('div', 'panel settings-panel');
  const label = node('label', '', 'Външен вид');
  const select = node('select');
  for (const [value, name] of [['system', 'Като системата'], ['light', 'Светъл'], ['dark', 'Тъмен']]) {
    const option = node('option', '', name);
    option.value = value;
    select.append(option);
  }
  select.value = state.theme;
  select.addEventListener('change', async () => {
    select.disabled = true;
    try {
      await saveTheme(select.value);
      state.theme = select.value;
      applyTheme();
    } catch (error) {
      select.value = state.theme;
      reportError(error);
    } finally {
      select.disabled = false;
    }
  });
  label.append(select);
  const currencyRow = node('div', 'setting-row');
  currencyRow.append(node('span', '', 'Основна валута'), node('strong', '', 'EUR'));
  const storage = node('div', 'setting-row');
  storage.append(node('span', '', 'Съхранение'), node('strong', '', 'На това устройство'));
  panel.append(label, currencyRow, storage);
  screen.append(panel);
  backupSettings(screen, {node, button, notify, async onRestore() {
    state = await readWorkspace();
    catalogPages.clear();
    scrollPositions.clear();
    marked.clear();
    applyTheme();
    render();
  }});
  updates.render(screen);
  jsonExchange.downloads(screen);
}


const modeSelect = document.querySelector('#price-mode');
modeSelect.addEventListener('change', async () => {
  if (!state) return;
  const previous = state.priceMode;
  const mode = modeSelect.value;
  state.priceMode = mode;
  modeSelect.disabled = true;
  refreshPriceMode();
  try {
    await saveSetting('priceMode', mode);
  } catch (error) {
    state.priceMode = previous;
    modeSelect.value = previous;
    refreshPriceMode();
    reportError(error);
  } finally {
    modeSelect.disabled = false;
  }
});

function refreshPriceMode() {
  if (location.hash === '#catalogs' || location.hash.startsWith('#catalogs/')) render();
  else search.refreshPrices();
}

function openArticle(article, trigger) {
  const origin = location.hash || '#search';
  const route = '#article/' + encodeURIComponent(article.id);
  articleOrigin = {route: origin, scroll: window.scrollY, trigger, workspace: state};
  history.pushState({articleFrom: origin}, '', route);
  render();
}

articleBack.addEventListener('click', () => {
  if (history.state?.articleFrom) {
    history.back();
    return;
  }
  const id = location.hash.slice('#article/'.length);
  const article = state?.articles.find(item => encodeURIComponent(item.id) === id);
  location.replace(article ? catalogRoute(article.catalogId) : '#catalogs');
});

function renderArticlePage(id) {
  if (!state) return;
  // Browser Forward can re-enter an article without going through a list button.
  if (!articleRoute && renderedRoute) {
    const origin = history.state?.articleFrom;
    if (!articleOrigin && origin) {
      articleOrigin = {route: origin, scroll: window.scrollY, trigger: document.activeElement, workspace: state};
    }
    scrollPositions.set(renderedRoute, window.scrollY);
  }
  const entering = articleRoute !== location.hash;
  articleRoute = location.hash;
  screen.hidden = true;
  articleScreen.hidden = false;
  document.body.classList.add('article-view');
  articleDetails.before(notice);
  const article = state.articles.find(item => encodeURIComponent(item.id) === id);
  if (article) renderArticleDetails(article);
  else {
    const title = node('h1', '', 'Артикулът не е наличен');
    title.id = 'details-title';
    title.tabIndex = -1;
    articleDetails.replaceChildren(title);
  }
  if (entering) {
    articleScreen.scrollTop = 0;
    articleDetails.querySelector('h1').focus({preventScroll: true});
  }
}

function render() {
  const [route, ...parts] = location.hash.slice(1).split('/');
  if (route === 'article') {
    renderArticlePage(parts[0]);
    return;
  }
  const page = Object.hasOwn(screens, route) ? route : 'search';
  if (articleRoute) {
    const origin = articleOrigin;
    articleRoute = articleOrigin = undefined;
    screen.before(notice);
    articleScreen.hidden = true;
    articleDetails.replaceChildren();
    document.body.classList.remove('article-view');
    screen.hidden = false;
    if (origin?.route === (location.hash || '#search') && origin.workspace === state) {
      window.scrollTo(0, origin.scroll);
      if (origin.trigger?.isConnected) origin.trigger.focus({preventScroll: true});
      return;
    }
  } else if (renderedRoute) scrollPositions.set(renderedRoute, window.scrollY);
  renderedRoute = undefined;
  const generation = ++renderGeneration;
  catalogId = page === 'catalogs' && parts[0]
    ? state?.catalogs.find(item => encodeURIComponent(item.id) === parts[0])?.id : undefined;
  const key = page === 'catalogs' ? catalogRoute(catalogId) :
    '#' + [page, ...parts].join('/');
  const restore = () => {
    if (generation !== renderGeneration) return;
    renderedRoute = key;
    window.scrollTo(0, scrollPositions.get(key) ?? 0);
  };
  document.querySelector('#location').textContent = screens[page];
  for (const link of document.querySelectorAll('nav a')) {
    if (link.hash === '#' + page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  if (state) modeSelect.value = state.priceMode;
  modeSelect.hidden = page === 'comparisons' || page === 'statistics';
  screen.replaceChildren();
  if (!state) {
    intro(screens[page], 'Зареждане на локалните данни…');
    return;
  }
  switch (page) {
    case 'catalogs': renderCatalogs(); break;
    case 'settings': renderSettings(); break;
    case 'comparisons': comparisons.render(screen, parts).then(restore); return;
    case 'statistics': statisticsUI.render(screen, parts).then(restore); return;
    default: renderSearch(restore); return;
  }
  restore();
}

function openEditor(store, record) {
  const article = store === 'articles';
  edit = {store, id: record?.id, catalogId, record};
  form.reset();
  document.querySelector('#more-fields').hidden = !article;
  document.querySelector('#more-fields').open = false;
  for (const [field, input] of editors) {
    const current = record?.[field];
    input.readOnly = Array.isArray(current);
    input.value = Array.isArray(current) ? current.length + ' записа от JSON' :
      current == null ? '' : String(Object.hasOwn(priceFields, field) ? current / 100 : current);
  }
  formError.hidden = true;
  document.querySelector('#editor-title').textContent = article
    ? (record ? 'Редактиране на артикул' : 'Нов артикул')
    : (record ? 'Преименуване на каталог' : 'Нов каталог');
  document.querySelector('#code-field').hidden = !article;
  document.querySelector('#price-field').hidden = !article;
  form.elements.name.value = record?.name ?? '';
  form.elements.code.value = record?.code ?? '';
  form.elements.price.value = record?.priceCents == null ? '' : (record.priceCents / 100).toFixed(2);
  dialog.showModal();
  form.elements.name.focus();
}

document.querySelector('#cancel').addEventListener('click', () => dialog.close());
form.addEventListener('submit', async event => {
  event.preventDefault();
  const {store, id, catalogId: parent, record} = edit;
  const fields = {name: form.elements.name.value.trim()};
  const price = form.elements.price.value;
  if (store === 'articles') {
    const [euros, cents = ''] = price.split(/[.,]/);
    fields.catalogId = parent;
    fields.code = form.elements.code.value.trim();
    if (price || record?.priceCents != null) {
      fields.priceCents = price ? Number(euros) * 100 + Number(cents.padEnd(2, '0')) : null;
    }
    for (const [field, input] of editors) {
      if (input.readOnly) continue;
      const value = input.value.trim();
      if (!value && record?.[field] == null) continue;
      try {
        if (Object.hasOwn(priceFields, field)) fields[field] = value ? eurosToCents(value) : null;
        else if (field === 'discount') {
          const number = Number(value.replace(',', '.'));
          if (!Number.isFinite(number) || number < 0 || number > 100) throw new Error('Въведи отстъпка между 0 и 100%.');
          fields[field] = value ? number : null;
        } else fields[field] = value;
      } catch (error) {
        formError.textContent = (priceFields[field] ?? articleFields[field]) + ' · ' + error.message;
        formError.hidden = false;
        return;
      }
    }
  }
  if (!fields.name || (fields.priceCents != null && !Number.isSafeInteger(fields.priceCents))) {
    formError.textContent = fields.name ? 'Въведи валидна цена.' : 'Въведи наименование.';
    formError.hidden = false;
    return;
  }
  const submit = form.querySelector('[type=submit]');
  submit.disabled = true;
  try {
    await saveRecord(store, fields, id);
    dialog.close();
    state = await readWorkspace();
    render();
  } catch (error) {
    formError.textContent = error.message || 'Записът е неуспешен.';
    formError.hidden = false;
    if (!dialog.open) reportError(error);
  } finally {
    submit.disabled = false;
  }
});

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
}

function reportError(error) {
  notice.textContent = 'Грешка при достъп до локалните данни. ' + (error.message ?? '');
  notice.hidden = false;
}

function updateOfflineStatus() {
  offline.textContent = cached
    ? (navigator.onLine ? 'Готово за офлайн работа' : 'Офлайн режим')
    : 'Подготовка за офлайн работа…';
}

history.scrollRestoration = 'manual';
window.addEventListener('hashchange', render);
window.addEventListener('online', updateOfflineStatus);
window.addEventListener('offline', updateOfflineStatus);

readWorkspace().then(workspace => {
  state = workspace;
  applyTheme();
  render();
}).catch(reportError);

const updates = setupUpdates({
  node, button,
  onReady() {
    cached = true;
    updateOfflineStatus();
  },
  onUnavailable(insecure) {
    offline.textContent = insecure ? 'Офлайн режимът изисква HTTPS' : 'Офлайн режимът е недостъпен';
  },
});
