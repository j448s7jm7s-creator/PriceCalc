import {comparisonChart, newComparison} from './comparisons.js';
import {commitExchange, exchangeFingerprint, inspectExchange, makeExport, readExchange} from './portable-exchange.js';
import {documentTypes, loadSchemas, schemaNames, validateExchange} from './portable-validator.js';
import {maxJSONBytes} from './portable-safety.js';
import {blockTypes} from './statistics.js';
import {renderBlock} from './statistic-render.js';

export const exchangeExamples = {
  'catalog.json': 'Примерен каталог', 'article.json': 'Примерен артикул',
  'comparison.json': 'Примерно сравнение на цени', 'statistic.json': 'Примерна статистика',
  'batch.json': 'Примерен пакет с документи',
};

const currency = new Intl.NumberFormat('bg-BG', {style: 'currency', currency: 'EUR'});

function folderLabel(folders, item) {
  const segments = [item.name];
  const visited = new Set([item.id]);
  let parent = folders.find(value => value.id === item.parentId);
  while (parent && !visited.has(parent.id)) {
    visited.add(parent.id);
    segments.unshift(parent.name);
    parent = folders.find(value => value.id === parent.parentId);
  }
  return segments.join(' / ');
}

export function createJSONUI({node, button, notify, onImport}) {
  const dialog = node('dialog', 'comparison-dialog json-dialog');
  dialog.setAttribute('aria-labelledby', 'json-dialog-title');
  document.body.append(dialog);

  function heading(title) {
    const element = node('h2', '', title);
    element.id = 'json-dialog-title';
    return element;
  }

  function field(parent, label, element) {
    const container = node('label', '', label);
    element.setAttribute('aria-label', label);
    container.append(element);
    parent.append(container);
    return element;
  }

  async function serialized(getDocument) {
    const schemas = await loadSchemas();
    const exported = makeExport(await getDocument(), schemas);
    return JSON.stringify(exported, null, 2) + '\n';
  }

  function saveFile(file, filename) {
    const url = URL.createObjectURL(file);
    const link = node('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function download(getDocument) {
    try {
      const source = await getDocument();
      const file = new Blob([await serialized(() => source)], {type: 'application/json'});
      saveFile(file, 'pricecalc-' + source.type + '.json');
    } catch (error) { notify(error.message); }
  }

  async function copy(getDocument) {
    const text = serialized(getDocument);
    try {
      if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({
          'text/plain': text.then(content => new Blob([content], {type: 'text/plain'})),
        })]);
      } else {
        await navigator.clipboard.writeText(await text);
      }
      notify('JSON е копиран.');
    } catch {
      try {
        const input = node('textarea');
        input.readOnly = true;
        input.value = await text;
        input.setAttribute('aria-label', 'JSON за копиране');
        dialog.replaceChildren(heading('Копирай JSON'), node('p', 'muted', 'Използвай командата за копиране на устройството.'),
          input, button('Затвори', () => dialog.close(), 'secondary'));
        if (!dialog.open) dialog.showModal();
        input.focus();
        input.select();
      } catch (error) { notify(error.message); }
    }
  }

  function miniComparison(data) {
    const view = node('ul', 'comparison-chart json-mini-chart');
    const chart = comparisonChart({...newComparison(data.title), ...data, items: data.items.map(item => ({
      ...item, prices: item.prices ?? {}, quantityMilli: item.quantityMilli ?? 1000,
    }))});
    for (const {item, amount, ratio} of chart.rows.slice(0, 8)) {
      const row = node('li', 'comparison-row');
      const labels = node('div', 'comparison-row-heading');
      labels.append(node('span', '', item.name), node('strong', 'comparison-price',
        amount == null ? 'Няма съпоставима цена' : amount === 0 ? 'Нулева цена' : currency.format(amount / 100)));
      const track = node('div', 'comparison-track');
      track.setAttribute('aria-hidden', 'true');
      const bar = node('span');
      bar.style.width = ratio * 100 + '%';
      track.append(bar);
      row.append(labels, track);
      view.append(row);
    }
    return view;
  }

  function sample(type, data, full = false) {
    if (type === 'comparison') return miniComparison(data);
    const container = node('div', 'json-sample');
    if (type === 'statistic') {
      for (const block of data.blocks.slice(0, 6)) {
        const preview = node('div', 'stat-block');
        if (block.type === 'image' || block.type === 'link') {
          preview.append(node('p', 'muted', blockTypes[block.type] + ' · ' + (block.caption || block.alt || block.label || '')));
        } else {
          const subset = {...block, ...(block.values ? {values: block.values.slice(0, 8)} : {}),
            ...(block.rows ? {rows: block.rows.slice(0, 6)} : {})};
          if (block.type === 'pie' && !subset.values.some(point => point.value > 0)) subset.values = block.values;
          preview.append(renderBlock(node, subset));
        }
        container.append(preview);
      }
    } else {
      for (const article of (type === 'catalog' ? (full ? data.articles : data.articles.slice(0, 8)) : [data])) {
        const price = article.individualGrossPriceCents != null ? currency.format(article.individualGrossPriceCents / 100) + ' с ДДС' :
          article.individualNetPriceCents != null ? currency.format(article.individualNetPriceCents / 100) + ' без ДДС' :
          article.listGrossPriceCents != null ? currency.format(article.listGrossPriceCents / 100) + ' с ДДС' :
          article.listNetPriceCents != null ? currency.format(article.listNetPriceCents / 100) + ' без ДДС' :
          article.listPriceCents != null ? currency.format(article.listPriceCents / 100) + ' · непотвърден ДДС' : '';
        container.append(node('p', '', [article.name, article.orderCode || article.code, price].filter(Boolean).join(' · ')));
      }
    }
    return container;
  }

  function open(inputKind, context) {
    if (dialog.open) return;
    let docs;
    let records;
    let options = {};
    let preview;
    let generation = 0;
    let busy = false;
    const pdf = inputKind === 'pdf';
    const fileInput = inputKind !== 'paste';
    const format = pdf ? 'PDF' : 'JSON';
    const source = fileInput ? node('input') : node('textarea');
    const form = node('form');
    form.append(heading(pdf ? 'Импортирай PDF от KSH' : fileInput ? 'Импортирай JSON' : 'Постави JSON'));
    if (fileInput) {
      source.type = 'file';
      source.accept = pdf ? '.pdf,application/pdf' : '.json,application/json';
      source.multiple = true;
      field(form, pdf ? 'Ценови листи на KSH / GRASS' : 'JSON файлове', source);
    } else {
      source.placeholder = '{"schemaVersion":1,"type":"comparison","data":{…}}';
      field(form, 'JSON текст', source);
    }
    const message = node('p', 'notice');
    message.setAttribute('role', 'status');
    if (pdf) message.style.whiteSpace = 'pre-line';
    message.hidden = true;
    const results = node('div', 'json-preview');
    const footer = node('div', 'actions');
    const close = button('Отказ', () => { if (!busy) dialog.close(); }, 'secondary');
    const view = button('Прегледай ' + format, analyze, 'secondary');
    const confirm = node('button', '', 'Потвърди импорта');
    confirm.type = 'submit';
    confirm.disabled = true;
    footer.append(close, view, confirm);
    form.append(message, results, footer);

    function showMessage(text) {
      message.hidden = !text;
      message.textContent = text;
    }

    function allFolderOptions(type) {
      const folders = type === 'comparison' ? records.comparisonFolders : records.statisticFolders;
      return [new Option('Според документа', 'file'), new Option('Без папка', ''),
        ...folders.map(folder => new Option(folderLabel(folders, folder), folder.id))];
    }

    function showPreview() {
      preview = inspectExchange(docs, records, options);
      results.replaceChildren(node('h3', '', 'Преглед · ' + docs.length + ' документа'));
      for (const {index, type, title, size, existing, suggestions, catalog} of preview) {
        const choice = options[index];
        const card = node('article', 'json-preview-card');
        card.append(node('strong', '', documentTypes[type] + ' · ' + title),
          node('p', 'muted', (type === 'catalog' ? size + ' артикула' :
            type === 'comparison' ? size + ' позиции' : type === 'statistic' ? size + ' блока' : '1 артикул') +
            (existing ? ' · Съвпадащ локален запис' : ' · Нов документ')));
        if (type === 'article') {
          const select = node('select');
          select.append(new Option('Според документа' + (catalog ? ' · ' + catalog.name : ''), ''),
            ...records.catalogs.map(item => new Option(item.name, item.id)));
          select.value = choice.catalogId ?? '';
          field(card, 'Каталог за артикула', select);
          select.onchange = () => {
            choice.catalogId = select.value || undefined;
            choice.action = 'copy';
            showPreview();
          };
        }
        if (existing) {
          const select = node('select');
          select.append(new Option('Създай копие', 'copy'), new Option('Обнови съществуващия запис', 'update'));
          select.value = choice.action ?? 'copy';
          field(card, 'При повторен импорт · ' + title, select);
          select.onchange = () => { choice.action = select.value; };
        }
        if (type === 'statistic' || type === 'comparison') {
          const folder = node('select');
          folder.append(...allFolderOptions(type));
          folder.value = choice.folderId ?? 'file';
          field(card, 'Папка за ' + title, folder);
          folder.onchange = () => { choice.folderId = folder.value === 'file' ? undefined : folder.value; };
        }
        const details = node('details');
        details.append(node('summary', '', type === 'comparison' ? 'Диаграма от JSON' : 'Извадка от документа'));
        const renderSample = () => {
          if (details.open && details.childElementCount === 1) details.append(sample(type, docs[index].data, pdf));
        };
        details.open = docs.length === 1;
        details.addEventListener('toggle', renderSample);
        renderSample();
        card.append(details);
        if (suggestions.length) {
          const links = node('details');
          links.append(node('summary', '', 'Предложения за свързване · ' + suggestions.length));
          for (const suggested of suggestions) {
            const checkbox = node('input');
            checkbox.type = 'checkbox';
            checkbox.checked = choice.links.includes(suggested.row);
            const left = docs[index].data.items[suggested.row].name;
            field(links, left + ' → ' + suggested.name + (suggested.code ? ' · ' + suggested.code : ''), checkbox);
            checkbox.onchange = () => {
              const set = new Set(choice.links);
              if (checkbox.checked) set.add(suggested.row);
              else set.delete(suggested.row);
              choice.links = [...set];
            };
          }
          card.append(links);
        }
        results.append(card);
      }
      confirm.disabled = false;
    }

    async function analyze() {
      if (busy) return;
      const request = ++generation;
      docs = undefined;
      confirm.disabled = true;
      view.disabled = true;
      results.replaceChildren();
      showMessage('Проверка на ' + format + '…');
      try {
        const schemas = await loadSchemas();
        let parsed;
        let notice = '';
        if (pdf) {
          const files = [...source.files];
          if (!files.length) throw new Error('Избери поне една PDF ценова листа на KSH.');
          const {readKSHPDF} = await import('./ksh-pdf.js');
          const catalogs = new Map();
          const skipped = [];
          let conflicts = 0;
          for (const [index, file] of files.entries()) {
            if (request !== generation || !dialog.open) return;
            const label = (index + 1) + '/' + files.length + ' · ' + file.name;
            showMessage(label);
            try {
              const result = await readKSHPDF(file, (page, total) => {
                if (request === generation && dialog.open) showMessage(label + ' · стр. ' + page + '/' + total);
              });
              const [catalog] = validateExchange(JSON.stringify(result.document), schemas);
              if (catalogs.has(catalog.data.id)) throw new Error('Серията вече има файл в този преглед. За другата версия избери файла отделно.');
              catalogs.set(catalog.data.id, catalog);
              conflicts += result.conflicts;
            } catch (error) {
              skipped.push(file.name + ' · ' + error.message);
            }
          }
          parsed = [...catalogs.values()];
          const skippedNotice = skipped.length ? '\nПропуснати файлове (' + skipped.length + '):\n' + skipped.join('\n') : '';
          if (!parsed.length) throw new Error('Няма каталози за импорт.' + skippedNotice);
          notice = 'Разчетени каталози: ' + parsed.length + '.' +
            (conflicts ? ' Изключени кодове с различни цени: ' + conflicts + '.' : '') + skippedNotice;
        } else if (fileInput) {
          const files = [...source.files];
          if (!files.length) throw new Error('Избери JSON файл.');
          if (files.reduce((total, file) => total + file.size, 0) > maxJSONBytes) throw new Error('Общият размер трябва да е до 32 MiB.');
          parsed = (await Promise.all(files.map(async file => validateExchange(await file.text(), schemas)))).flat();
        } else parsed = validateExchange(source.value, schemas);
        const snapshot = await readExchange();
        if (request !== generation || !dialog.open) return;
        docs = parsed;
        records = snapshot;
        options = Object.fromEntries(docs.map(({type}, index) => [index, {
          action: pdf ? 'update' : 'copy', preserveNames: pdf, links: [], ...(type === 'article' && context.catalogId ? {catalogId: context.catalogId} : {}),
          ...(type === context.type && context.folderId != null ? {folderId: context.folderId} : {}),
        }]));
        showPreview();
        showMessage(notice);
      } catch (error) {
        if (request === generation) showMessage(error.message);
      } finally {
        if (request === generation) view.disabled = false;
      }
    }

    source.addEventListener(fileInput ? 'change' : 'input', () => {
      generation++;
      docs = undefined;
      confirm.disabled = true;
      view.disabled = false;
      results.replaceChildren();
      showMessage('');
      if (fileInput && source.files.length) analyze();
    });
    dialog.oncancel = event => { if (busy) event.preventDefault(); };
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!docs || busy || confirm.disabled) return;
      busy = true;
      confirm.disabled = close.disabled = view.disabled = source.disabled = true;
      showMessage('');
      try {
        const saved = await commitExchange(docs, options, exchangeFingerprint(preview));
        dialog.close();
        await onImport(saved);
      } catch (error) {
        showMessage(error.message);
        // A fresh preview lets the user resolve conflicts with changes from another tab.
        confirm.disabled = true;
      } finally {
        busy = false;
        close.disabled = view.disabled = source.disabled = false;
      }
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function actions(target, getDocument, context = {}) {
    const group = node('details', 'json-actions');
    const links = node('div', 'json-action-links');
    links.append(button('Импортирай JSON', () => open('file', context), 'secondary'),
      button('Постави JSON', () => open('paste', context), 'secondary'));
    if (getDocument) links.append(button('Експортирай JSON', () => download(getDocument), 'secondary'),
      button('Копирай JSON', () => copy(getDocument), 'secondary'));
    group.append(node('summary', '', 'JSON обмен'), links);
    target.append(group);
  }

  function downloads(target) {
    const section = node('section', 'panel json-downloads');
    section.append(node('h2', '', 'JSON обмен с ChatGPT'));
    const files = [
      ['PRICECALC_JSON_GUIDE.md', 'Ръководство за ChatGPT'],
      ...schemaNames.map(name => ['json/schemas/' + name + '.schema.json', 'Схема · ' +
        (documentTypes[name] ?? (name === 'batch' ? 'Пакет' : 'Общи определения'))]),
      ...Object.entries(exchangeExamples).map(([file, label]) => ['json/examples/' + file, label]),
    ];
    for (const [file, label] of files) {
      const link = node('a', 'external-document-link', label);
      link.href = new URL('./' + file, import.meta.url).href;
      link.download = file.split('/').at(-1);
      link.addEventListener('click', async event => {
        event.preventDefault();
        try {
          const response = await fetch(link.href);
          if (!response.ok) throw new Error('Файлът не е достъпен.');
          saveFile(await response.blob(), link.download);
        } catch (error) {
          notify(error.message);
        }
      });
      section.append(link);
    }
    target.append(section);
  }

  return {actions, downloads, openKSHPDF: () => open('pdf', {})};
}
