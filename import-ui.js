import {mappingFields} from './import-adapters.js';
import {commitImport, readCatalogArticles} from './db.js';
import {planImport, priceFields, priceSnapshot} from './import-model.js';

const format = new Intl.NumberFormat('bg-BG', {style: 'currency', currency: 'EUR'});
const kinds = {article: 'Артикул', kit: 'Комплект', component: 'Компонент'};

export function describeKind(kind) {
  return kinds[kind] ?? kinds.article;
}

export function previewPrices(data) {
  return Object.entries(priceSnapshot(data))
    .map(([field, amount]) => (data.unit === 'бр.' && ['priceCents', 'grossPriceCents'].includes(field) ?
      'Цена на брой' + (field === 'grossPriceCents' ? ' с ДДС' : '') : priceFields[field]) +
      ' ' + format.format(amount / 100)).join(' · ');
}

export function setupImport({onComplete, getCatalogs}) {
  const dialog = document.querySelector('#import-dialog');
  const file = dialog.querySelector('#import-file');
  const table = dialog.querySelector('#import-sheet');
  const catalog = dialog.querySelector('#import-catalog');
  const name = dialog.querySelector('#import-name');
  const currency = dialog.querySelector('#import-eur');
  const status = dialog.querySelector('#import-status');
  const preview = dialog.querySelector('#import-preview');
  const submit = dialog.querySelector('#import-confirm');
  const close = dialog.querySelector('#import-close');
  let session;
  let worker;
  let workbook;
  let snapshot;
  let fixedCatalog;
  let busy = false;
  let mappingRequest = 0;
  let mappedTable;
  let activeMapping;
  const mapper = document.createElement('details');
  addText(mapper, 'summary', 'Съпоставяне на Excel колоните');
  const headerLabel = addText(mapper, 'label', 'Ред със заглавията');
  const headerInput = document.createElement('input');
  headerInput.type = 'number';
  headerInput.min = '1';
  headerLabel.append(headerInput);
  const links = document.createElement('div');
  mapper.append(links);
  preview.before(mapper);
  mapper.hidden = true;

  function requestMapping(headerOnly = false) {
    snapshot = undefined;
    mappedTable = undefined;
    submit.disabled = true;
    preview.replaceChildren();
    message('Подготвя се прегледът…');
    worker.postMessage({request: ++mappingRequest, sheet: workbook.tables[Number(table.value)].name,
      ...(headerOnly ? {headerRow: Number(headerInput.value)} : {mapping: activeMapping})});
  }

  function drawColumns(descriptor, saved) {
    headerInput.value = descriptor.headerRow;
    headerInput.max = descriptor.lastRow;
    const signature = JSON.stringify(descriptor.columns.map(({index, label}) => [index, label]));
    const retained = saved?.sheet === workbook.tables[Number(table.value)].name &&
      saved.headerRow === descriptor.headerRow && saved.signature === signature ? saved.fields : null;
    const fields = Object.fromEntries(descriptor.columns.map(({index, field}) => [index, retained ? (retained[index] || '') : field]));
    activeMapping = {sheet: workbook.tables[Number(table.value)].name, headerRow: descriptor.headerRow, signature, fields};
    links.replaceChildren();
    for (const column of descriptor.columns) {
      const row = addText(links, 'label', column.letter + (column.label ? ' · ' + column.label : ''));
      const select = document.createElement('select');
      select.setAttribute('aria-label', 'Колона ' + column.letter);
      select.append(new Option('Пропусни', ''), ...Object.entries(mappingFields).map(([field, label]) => new Option(label, field)));
      select.value = fields[column.index];
      select.addEventListener('change', () => {
        fields[column.index] = select.value;
        requestMapping();
      });
      row.append(select);
    }
    if (!Object.values(fields).includes('name')) mapper.open = true;
    requestMapping();
  }

  function chooseMapping() {
    const descriptor = workbook.tables[Number(table.value)];
    const saved = getCatalogs().find(item => item.id === catalog.value)?.excelMapping;
    const signature = JSON.stringify(descriptor.columns.map(({index, label}) => [index, label]));
    if (saved?.sheet === descriptor.name && saved.headerRow !== descriptor.headerRow) {
      headerInput.value = saved.headerRow;
      requestMapping(true);
    } else {
      drawColumns(descriptor, saved?.signature === signature ? saved : null);
    }
  }

  headerInput.addEventListener('change', () => {
    if (workbook?.mapping) requestMapping(true);
  });

  function message(text) {
    status.textContent = text;
    status.hidden = !text;
  }

  function addText(parent, tag, content) {
    const element = document.createElement(tag);
    element.textContent = content;
    parent.append(element);
    return element;
  }

  async function renderPreview() {
    const request = {};
    snapshot = undefined;
    if (session) session.request = request;
    submit.disabled = true;
    preview.replaceChildren();
    message('');
    name.closest('label').hidden = Boolean(catalog.value);
    currency.closest('label').hidden = !workbook?.confirmCurrency;
    if (!workbook || (workbook.mapping && !mappedTable)) return;
    const selected = workbook.mapping ? mappedTable : workbook.tables[Number(table.value)];
    const target = catalog.value;
    const previous = target ? await readCatalogArticles(target) : [];
    if (session?.request !== request || !dialog.open) return;
    const plan = planImport(selected.rows, previous, workbook.sourceId);
    const issues = [...selected.issues, ...plan.conflicts];
    const conflicts = new Set(plan.conflicts.map(issue => issue.source));
    const validRows = selected.rows.filter(row => !conflicts.has(row.source));
    const kitCount = validRows.filter(row => row.data.kind === 'kit').length;
    const components = validRows.filter(row => row.data.kind === 'component').length;
    const priceCount = validRows.reduce((count, row) => count + Object.keys(priceSnapshot(row.data)).length, 0);
    const componentRows = validRows.reduce((count, row) => count + (row.data.components?.length ?? 0), 0);
    addText(preview, 'h3', 'Преглед преди запис');
    const metrics = addText(preview, 'div', '');
    metrics.className = 'import-metrics';
    for (const [label, count] of [['Нови', plan.created], ['Обновени', plan.updated], ['Без промяна', plan.unchanged],
      ['Дублирани редове', selected.duplicates], ['Грешки', issues.length], ['Комплекти', kitCount],
      ['Компоненти като артикули', components], ['Редове в комплекти', componentRows], ['Артикулни цени', priceCount]]) {
      const metric = addText(metrics, 'div', label);
      addText(metric, 'strong', String(count));
    }
    if (workbook.hidden.length) addText(preview, 'p', 'Скрити листове извън общия импорт · ' + workbook.hidden.join(', '));
    for (const warning of selected.warnings ?? []) addText(preview, 'p', warning);

    if (issues.length) {
      const diagnostics = addText(preview, 'details', '');
      addText(diagnostics, 'summary', 'Диагностика · ' + issues.length + ' записа');
      const list = addText(diagnostics, 'ul', '');
      for (const {source, message: text} of issues.slice(0, 100)) addText(list, 'li', source + ' · ' + text);
      if (issues.length > 100) addText(diagnostics, 'p', 'Показани са първите 100 записа.');
    }

    if (validRows.length) {
      addText(preview, 'h3', 'Първи ' + Math.min(validRows.length, 20) + ' записа');
      const records = addText(preview, 'ul', '');
      records.className = 'panel records';
      for (const {data} of validRows.slice(0, 20)) {
        const item = addText(records, 'li', '');
        const record = addText(item, 'div', '');
        addText(record, 'strong', data.name);
        addText(record, 'div', [data.code, describeKind(data.kind), previewPrices(data)].filter(Boolean).join(' · '));
      }
    }

    snapshot = {rows: selected.rows, sourceId: workbook.sourceId, catalogId: target || undefined,
      fingerprint: plan.fingerprint, excelMapping: workbook.mapping ? activeMapping : undefined};
    const mappingChanged = workbook.mapping && validRows.length &&
      JSON.stringify(getCatalogs().find(item => item.id === target)?.excelMapping) !== JSON.stringify(activeMapping);
    if (workbook.confirmCurrency && issues.length) {
      message('Има грешки в данните на GStroy. Импортът е спрян до проверка на източника.');
    } else {
      if (issues.length) message('Записите с грешки ще бъдат пропуснати.');
      submit.disabled = busy || (!plan.changes.length && !mappingChanged) || (workbook.confirmCurrency && !currency.checked);
    }
  }

  function refresh() {
    renderPreview().catch(error => message(error.message));
  }

  file.addEventListener('change', () => {
    worker?.terminate();
    worker = undefined;
    workbook = undefined;
    mappedTable = undefined;
    mapper.hidden = true;
    mapper.open = false;
    currency.checked = false;
    table.closest('label').hidden = true;
    refresh();
    const selected = file.files[0];
    if (!selected) return;
    message('Файлът се анализира локално…');
    const current = new Worker(new URL('./import-worker.js', import.meta.url));
    worker = current;
    current.onerror = () => {
      if (worker === current) message('Файлът не може да бъде прочетен.');
      current.terminate();
    };
    current.onmessage = ({data}) => {
      if (worker !== current) return;
      if (data.request) {
        if (data.request !== mappingRequest) return;
        if (data.error) {
          mapper.open = true;
          message(data.error);
        } else if (data.result.columns) {
          const saved = getCatalogs().find(item => item.id === catalog.value)?.excelMapping;
          drawColumns(data.result, saved);
        } else {
          mappedTable = data.result;
          refresh();
        }
        return;
      }
      if (!data.mapping) current.terminate();
      if (data.error) {
        message(data.error);
        return;
      }
      workbook = data;
      table.replaceChildren(...data.tables.map((item, index) => new Option(item.name, index)));
      table.closest('label').hidden = data.tables.length < 2;
      const suggestedName = data.confirmCurrency ? data.tables[0].name : selected.name.replace(/\.[^.]+$/, '');
      if (!fixedCatalog && !catalog.value) {
        const catalogs = getCatalogs();
        const existing = catalogs.find(item => item.name === suggestedName) ??
          (data.confirmCurrency ? catalogs.find(item => item.importSource === data.sourceId) : undefined);
        if (existing) catalog.value = existing.id;
      }
      if (!catalog.value) name.value = suggestedName;
      mapper.hidden = !data.mapping;
      if (data.mapping) {
        const saved = getCatalogs().find(item => item.id === catalog.value)?.excelMapping;
        const savedSheet = data.tables.findIndex(item => item.name === saved?.sheet);
        if (savedSheet >= 0) table.value = savedSheet;
        chooseMapping();
      } else refresh();
    };
    current.postMessage(selected);
  });

  for (const field of [table, catalog]) field.addEventListener('change', () => {
    if (workbook?.mapping) chooseMapping();
    else refresh();
  });
  currency.addEventListener('change', refresh);
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    worker?.terminate();
    worker = undefined;
    session = undefined;
  });
  dialog.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled || !snapshot || busy) return;
    const catalogName = name.value.trim();
    if (!snapshot.catalogId && !catalogName) {
      message('Въведи име на каталога.');
      name.focus();
      return;
    }
    busy = true;
    mapper.inert = true;
    for (const field of [submit, close, file, table, catalog, name, currency]) field.disabled = true;
    try {
      const result = await commitImport({...snapshot, name: catalogName});
      dialog.close();
      await onComplete(result);
    } catch (error) {
      message(error.message);
    } finally {
      busy = false;
      mapper.inert = false;
      for (const field of [close, file, table, name, currency]) field.disabled = false;
      catalog.disabled = Boolean(fixedCatalog);
      if (dialog.open) {
        // Refresh the button using the latest plan while keeping the diagnostic visible.
        const diagnostic = status.textContent;
        await renderPreview().catch(error => message(error.message));
        if (diagnostic) message(diagnostic);
      }
    }
  });

  return function open(targetId) {
    session = {};
    workbook = undefined;
    mapper.hidden = true;
    fixedCatalog = targetId;
    dialog.querySelector('form').reset();
    catalog.replaceChildren(new Option('Нов каталог', ''), ...getCatalogs().map(item => new Option(item.name, item.id)));
    catalog.value = targetId ?? '';
    catalog.disabled = Boolean(targetId);
    table.closest('label').hidden = true;
    dialog.showModal();
    refresh();
  };
}
