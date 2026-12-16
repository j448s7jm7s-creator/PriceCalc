import {facets, searchArticlePayload} from './search-index.js';

const sorts = {
  best: 'Най-добро съвпадение', low: 'Най-ниска цена', high: 'Най-висока цена',
  alpha: 'Азбучен ред', recent: 'Последно актуализирани',
};

export function createSearch({node, button, icon, recent, saveRecent, favoriteIds, getMode, showResults, onError, selected, addSelected}) {
  const view = {query: '', filters: {}, sort: 'best', page: 0, submitted: false, favoritesOnly: false};
  const knownLabels = new Map();
  let workspace;
  let worker;
  let ready = false;
  let active;
  let pending;
  let task = 0;
  let historyTimer;
  let historyDirty = false;
  let filterPanelOpen = false;
  let historyPanelOpen = false;
  let updateMode;
  let updateFavorites;
  let byId = new Map();
  let searchableCount = 0;
  let stars;

  function advance() {
    if (!ready || active || !pending) return;
    active = pending;
    pending = undefined;
    worker.postMessage({type: 'query', task: active.id, options: active.options});
  }

  function index(data) {
    if (workspace === data) return;
    const previous = workspace;
    workspace = data;
    stars = undefined;
    byId = new Map(data.articles.map(article => [article.id, article]));
    for (const id of selected) if (!byId.has(id)) selected.delete(id);
    const inactive = new Set(data.catalogs.filter(catalog => catalog.inactive === true).map(catalog => catalog.id));
    const catalogs = data.catalogs.filter(catalog => !inactive.has(catalog.id));
    const articles = data.articles.filter(article => !inactive.has(article.catalogId));
    searchableCount = articles.length;
    if (inactive.has(view.filters.catalogId)) delete view.filters.catalogId;
    if (worker && previous && previous.catalogs.length === data.catalogs.length &&
        previous.articles.length === data.articles.length &&
        data.catalogs.every((catalog, i) => {
          const old = previous.catalogs[i];
          return old.id === catalog.id && old.name === catalog.name && old.inactive === catalog.inactive &&
            old.quoteDiscountBps === catalog.quoteDiscountBps;
        }) && data.articles.every((article, i) => {
          const old = previous.articles[i];
          return old.id === article.id && old.revision === article.revision && old.updatedAt === article.updatedAt;
        })) return;
    worker?.terminate();
    ready = false;
    active = undefined;
    pending = undefined;
    const current = new Worker(new URL('./search-worker.js', import.meta.url), {type: 'module'});
    worker = current;
    current.onmessage = ({data: response}) => {
      if (worker !== current) return;
      if (response.type === 'ready') {
        ready = true;
        advance();
        return;
      }
      const completed = active;
      active = undefined;
      if (response.type === 'error') {
        const failed = pending ?? completed;
        if (failed) failed.finish(null, response.message);
        else onError(response.message);
        pending = undefined;
      } else if (completed && !pending && completed.id === task && response.task === completed.id) {
        completed.finish(response.result);
      }
      advance();
    };
    current.onerror = () => {
      if (worker !== current) return;
      const message = 'Локалният индекс за търсене не може да се зареди.';
      if (active || pending) (pending ?? active).finish(null, message);
      else onError(message);
    };
    current.postMessage({type: 'index-start', catalogs});
    const batchSize = 1000;
    let offset = 0;
    function sendBatch() {
      if (worker !== current) return;
      if (offset >= articles.length) {
        current.postMessage({type: 'index-finish'});
        return;
      }
      current.postMessage({type: 'index-chunk', articles: articles.slice(offset, offset + batchSize).map(searchArticlePayload)});
      offset += batchSize;
      setTimeout(sendBatch, 0);
    }
    sendBatch();
  }

  function render(container, data, onReady) {
    index(data);
    const field = node('form', 'search-field panel');
    field.setAttribute('role', 'search');
    field.autocomplete = 'off';
    const input = node('input');
    input.type = 'search';
    input.name = 'pricecalc-search-query';
    input.autocomplete = 'off';
    input.setAttribute('autocorrect', 'off');
    input.setAttribute('autocapitalize', 'none');
    input.setAttribute('inputmode', 'search');
    input.setAttribute('enterkeyhint', 'search');
    input.spellcheck = false;
    input.placeholder = 'Напр. movento 500 или код за поръчка';
    input.setAttribute('aria-label', 'Търси артикул');
    input.value = view.query;
    input.maxLength = 200;
    const clearQuery = button('×', () => {
      remember();
      setQuery('');
      input.focus();
    }, 'clear-search');
    clearQuery.setAttribute('aria-label', 'Изчисти търсенето');
    field.append(icon('search'), input, clearQuery);

    const historyPanel = node('details', 'recent-searches');
    const historyContent = node('div', 'recent-list');
    historyPanel.open = historyPanelOpen;
    historyPanel.addEventListener('toggle', () => {
      historyPanelOpen = historyPanel.open;
      if (historyPanelOpen) showHistory();
    });
    historyPanel.append(node('summary', '', 'Последни търсения'), historyContent);
    function showHistory() {
      const queries = recent();

      historyContent.replaceChildren(...queries.map(query => button(query, () => {
        historyDirty = true;
        setQuery(query);
        remember();
        input.focus();
      }, 'secondary')));
      if (!queries.length) historyContent.append(node('span', 'muted', 'Няма запазени търсения.'));
      else historyContent.append(button('Изтрий историята', () => {
        clearTimeout(historyTimer);
        historyDirty = false;
        saveRecent([]);
        showHistory();
      }, 'back'));
    }

    function remember(renderHistory = true) {
      clearTimeout(historyTimer);
      if (!historyDirty) return;
      historyDirty = false;
      const query = view.query.trim();
      if (!query || query === recent()[0]) return;
      const rest = recent().filter(value => value.toLocaleLowerCase('bg') !== query.toLocaleLowerCase('bg'));
      saveRecent([query, ...rest].slice(0, 10));
      if (renderHistory && historyPanel.isConnected) showHistory();
    }

    const filterPanel = node('details', 'search-filters panel');
    const filterSummary = node('summary', '', 'Филтри');
    const filterGrid = node('div', 'filter-grid');
    const selectors = new Map();
    for (const [key, label] of Object.entries(facets)) {
      const group = node('label', '', label);
      const select = node('select');
      select.setAttribute('aria-label', label);
      select.append(new Option('Всички', ''));
      select.addEventListener('change', () => {
        view.filters[key] = select.value;
        request(true);
      });
      selectors.set(key, select);
      group.append(select);
      filterGrid.append(group);
    }

    const priceFields = node('div', 'price-range');
    const priceCount = node('small', 'muted');
    const priceError = node('small', 'filter-error');
    priceError.setAttribute('role', 'status');
    priceFields.append(node('span', '', 'Ценови диапазон (EUR)'), priceCount);
    const priceInputs = new Map();
    for (const [key, label] of [['min', 'От'], ['max', 'До']]) {
      const priceInput = node('input');
      priceInput.inputMode = 'decimal';
      priceInput.maxLength = 14;
      priceInput.placeholder = label;
      priceInput.setAttribute('aria-label', 'Цена ' + label.toLowerCase());
      if (view.filters[key] != null) priceInput.value = String(view.filters[key] / 100);
      priceInput.addEventListener('input', () => {
        const numbers = {};
        for (const [bound, element] of priceInputs) {
          const value = element.value.trim().replace(',', '.');
          if (value && !/^\d+(?:\.\d{0,2})?$/.test(value)) {
            priceError.textContent = 'Въведи цена с до два знака след десетичната запетая.';
            return;
          }
          numbers[bound] = value ? Math.round(Number(value) * 100) : null;
        }
        if (numbers.min != null && numbers.max != null && numbers.min > numbers.max) {
          priceError.textContent = 'Минималната цена трябва да е до максималната.';
          return;
        }
        priceError.textContent = '';
        Object.assign(view.filters, numbers);
        request(true);
      });
      priceInputs.set(key, priceInput);
      priceFields.append(priceInput);
    }
    priceFields.append(priceError);
    const clearFilters = button('Изчисти всички филтри', () => {
      view.filters = {};
      view.favoritesOnly = false;
      for (const select of selectors.values()) select.value = '';
      for (const input of priceInputs.values()) input.value = '';
      priceError.textContent = '';
      request(true);
    }, 'back');
    filterPanel.open = filterPanelOpen;
    filterPanel.addEventListener('toggle', () => { filterPanelOpen = filterPanel.open; });
    filterPanel.append(filterSummary, filterGrid, priceFields, clearFilters);

    const favorites = button('☆ Любими', () => {
      view.favoritesOnly = !view.favoritesOnly;
      request(true);
    }, 'secondary favorite-filter');
    const toolbar = node('div', 'result-toolbar');
    const title = node('h2', 'section-title');
    title.setAttribute('aria-live', 'polite');
    const sort = node('select');
    sort.setAttribute('aria-label', 'Подреждане');
    for (const [mode, label] of Object.entries(sorts)) sort.append(new Option(label, mode));
    sort.value = view.sort;
    sort.addEventListener('change', () => {
      view.sort = sort.value;
      request(true);
    });
    toolbar.append(title, sort);

    const selection = node('div', 'selection-bar');
    const selectionLabel = node('span');
    const clearSelection = button('Изчисти маркираните', () => {
      selected.clear();
      for (const checkbox of results.querySelectorAll('input[type="checkbox"]')) checkbox.checked = false;
      showSelection();
    }, 'back');
    selection.append(selectionLabel, button('Добави към сравнение', addSelected), clearSelection);
    function showSelection() {
      selection.hidden = !selected.size;
      selectionLabel.textContent = 'Маркирани · ' + selected.size;
    }

    const results = node('div', 'search-results');
    const controls = node('div', 'pagination');
    const position = node('span', 'muted');
    const previous = button('← Предишни', () => changePage(-1), 'secondary');
    const next = button('Следващи →', () => changePage(1), 'secondary');
    controls.append(previous, position, next);
    function changePage(delta) {
      view.page += delta;
      request(false);
      toolbar.scrollIntoView({block: 'nearest'});
    }

    function display(response, error) {
      if (!container.contains(field)) return;
      results.removeAttribute('aria-busy');
      if (error) {
        title.textContent = 'Търсенето е недостъпно';
        results.replaceChildren(node('p', 'notice', error));
        controls.hidden = true;
        onReady?.();
        onReady = undefined;
        return;
      }
      view.page = response.page;
      title.textContent = (view.favoritesOnly ? 'Любими' : view.query.trim() ? 'Резултати' : 'Артикули') + ' · ' + response.total + (response.approximate ? ' · Приблизителни' : '') + (response.priceQuery ? ' · диапазон с ДДС' : '');
      for (const [key, select] of selectors) {
        const chosen = view.filters[key] ?? '';
        const options = response.facets[key];
        const labels = knownLabels.get(key) ?? new Map();
        for (const {value, label} of options) labels.set(value, label);
        knownLabels.set(key, labels);
        const defaultLabel = key === 'dimensions' ? 'Всички размери' : 'Всички';
        select.replaceChildren(new Option(defaultLabel + ' · ' + response.facetTotals[key], ''),
          ...options.map(({value, label, count}) => new Option(label + ' · ' + count, value)));
        if (chosen && !options.some(option => option.value === chosen)) {
          select.append(new Option((labels.get(chosen) ?? chosen) + ' · 0', chosen));
        }
        select.value = chosen;
      }
      priceCount.textContent = response.priceCounts.matched + ' от ' + response.priceCounts.eligible + ' с приложима цена';
      showResults(results, response.ids.map(id => byId.get(id)), {
        query: view.query, searchableCount, resultCount: response.total, priceQuery: response.priceQuery, favoritesOnly: view.favoritesOnly, filtered: Object.values(view.filters).some(value => value != null && value !== ''),
        selected, select(id, checked) {
          if (checked) selected.add(id);
          else selected.delete(id);
          showSelection();
        },
      });
      controls.hidden = response.total <= response.pageSize;
      previous.disabled = !response.page;
      next.disabled = (response.page + 1) * response.pageSize >= response.total;
      position.textContent = (response.page * response.pageSize + 1) + '–' +
        Math.min((response.page + 1) * response.pageSize, response.total) + ' от ' + response.total;
      onReady?.();
      onReady = undefined;
    }

    let typingTimer;
    function request(resetPage) {
      clearTimeout(typingTimer);
      if (resetPage) view.page = 0;
      const ids = view.favoritesOnly || view.sort === 'best' ? (stars ??= favoriteIds()) : null;
      const options = {...view, filters: {...view.filters}, mode: getMode(),
        favorites: view.favoritesOnly ? ids : null, starred: view.sort === 'best' ? ids : null};
      favorites.setAttribute('aria-pressed', String(view.favoritesOnly));
      favorites.textContent = (view.favoritesOnly ? '★' : '☆') + ' Любими';
      const activeFilters = Object.values(view.filters).filter(value => value != null && value !== '').length;
      filterSummary.textContent = activeFilters ? 'Филтри · ' + activeFilters : 'Филтри';
      clearQuery.hidden = !view.query;
      results.setAttribute('aria-busy', 'true');
      previous.disabled = true;
      next.disabled = true;
      pending = {id: ++task, options, finish: display};
      advance();
    }

    function setQuery(value, defer = false) {
      if (input.value !== value) input.value = value;
      view.query = value;
      view.submitted = false;
      if (!defer) {
        request(true);
        return;
      }
      clearTimeout(typingTimer);
      pending = undefined;
      task++;
      clearQuery.hidden = !value;
      typingTimer = setTimeout(() => {
        if (container.contains(field)) request(true);
      }, 175);
    }
    input.addEventListener('input', event => {
      if (event.isComposing) return;
      setQuery(input.value, true);
      historyDirty = true;
      clearTimeout(historyTimer);
      historyTimer = setTimeout(remember, 600);
    });
    input.addEventListener('blur', event => { if (!historyPanel.contains(event.relatedTarget)) remember(false); });
    field.addEventListener('submit', event => {
      event.preventDefault();
      view.submitted = true;
      request(true);
      remember();
    });

    showHistory();
    showSelection();
    controls.hidden = true;
    const quickFilters = node('div', 'search-quick-filters');
    quickFilters.append(favorites);
    container.append(field, historyPanel, quickFilters, filterPanel, toolbar, selection, results, controls);
    updateFavorites = () => {
      stars = undefined;
      if ((view.favoritesOnly || view.sort === 'best') && container.contains(field)) request(false);
    };
    updateMode = () => { if (container.contains(field)) request(false); };
    request(false);
  }

  return {render, refreshPrices: () => updateMode?.(), refreshFavorites: () => updateFavorites?.()};
}
