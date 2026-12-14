import {appendCatalogItems, comparisonChart, comparisonDate, comparisonItem, comparisonSorts, newComparison,
  parseQuantity, reorderItems, snapshotArticle, vatLabels} from './comparisons.js';
import {changeFolder, createComparison, deleteComparison, duplicateComparison,
  readComparisons, updateComparison} from './comparison-db.js';
import {eurosToCents} from './import-model.js';

const money = new Intl.NumberFormat('bg-BG', {style: 'currency', currency: 'EUR'});
const number = new Intl.NumberFormat('bg-BG', {maximumFractionDigits: 3});
const percent = new Intl.NumberFormat('bg-BG', {style: 'percent', maximumFractionDigits: 2});
const formatMoney = cents => money.format(cents / 100);
const formatDate = date => date ? date.split('-').reverse().join('.') : '';
const differenceText = ({cents, percent: change}) =>
  (cents > 0 ? '+' : '') + formatMoney(cents) +
  (change == null ? ' · процентът е неприложим при нулева база' : ' · ' + (change > 0 ? '+' : '') + percent.format(change / 100));

export function createComparisonUI({node, button, intro, refresh, getMode, notify, jsonActions}) {
  const dialog = node('dialog', 'comparison-dialog');
  dialog.setAttribute('aria-labelledby', 'comparison-dialog-title');
  document.body.append(dialog);
  let busy = false;
  let reorder = null;
  let calculationsOpen = false;
  let actionsOpen = false;

  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  const add = (target, title, action, style = 'secondary') => target.append(button(title, action, style));
  function field(form, label, value = '', options = {}) {
    const wrapper = node('label', '', label);
    const input = node(options.tag ?? 'input');
    input.setAttribute('aria-label', label);
    if (options.type) input.type = options.type;
    if (options.inputMode) input.inputMode = options.inputMode;
    if (options.required) input.required = true;
    if (options.maxLength) input.maxLength = options.maxLength;
    if (options.choices) input.append(...options.choices.map(([key, text]) => new Option(text, key)));
    input.value = value ?? '';
    wrapper.append(input);
    form.append(wrapper);
    return input;
  }

  function modal(title, content, save, submitLabel = 'Запази') {
    const form = node('form');
    const heading = node('h2', '', title);
    heading.id = 'comparison-dialog-title';
    form.append(heading);
    content(form);
    const error = node('p', 'notice');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const actions = node('div', 'actions');
    const cancel = button('Отказ', () => dialog.close(), 'secondary');
    const confirm = node('button', '', submitLabel);
    confirm.type = 'submit';
    actions.append(cancel, confirm);
    form.append(error, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      error.hidden = true;
      cancel.disabled = confirm.disabled = true;
      try {
        const afterSave = await save();
        dialog.close();
        afterSave?.();
      } catch (problem) {
        error.textContent = problem.message;
        error.hidden = false;
      } finally {
        busy = false;
        cancel.disabled = confirm.disabled = false;
      }
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function go(id = '', folder = false) {
    const hash = '#comparisons' + (id ? '/' + (folder ? 'folder/' : '') + id : '');
    if (location.hash === hash) refresh();
    else location.hash = hash;
  }

  function required(input) {
    const value = input.value.trim();
    if (!value) throw new Error('Въведи ' + input.getAttribute('aria-label').toLocaleLowerCase('bg') + '.');
    return value;
  }

  function folderPath(folders, id) {
    const map = new Map(folders.map(folder => [folder.id, folder]));
    const path = [];
    let item = map.get(id);
    while (item && !path.includes(item)) {
      path.unshift(item);
      item = map.get(item.parentId);
    }
    return path;
  }

  function folderChoices(folders, omitId) {
    const options = folders.map(folder => [folder.id, folderPath(folders, folder.id)])
      .filter(([, path]) => !path.some(item => item.id === omitId))
      .map(([id, path]) => [id, path.map(item => item.name).join(' / ')])
      .sort((a, b) => a[1].localeCompare(b[1], 'bg'));
    return [['', 'Без папка'], ...options];
  }

  function folderEditor(folders, parentId, folder) {
    let name;
    let parent;
    modal(folder ? 'Настройки на папката' : 'Нова папка', form => {
      name = field(form, 'Име на папката', folder?.name, {required: true, maxLength: 160});
      parent = field(form, 'Родителска папка', folder ? folder.parentId : parentId, {
        tag: 'select', choices: folderChoices(folders, folder?.id),
      });
    }, async () => {
      const result = await changeFolder({id: folder?.id, name: required(name), parentId: parent.value || null});
      return () => go(result.id, true);
    });
  }

  function comparisonEditor(folders, folderId, document) {
    const fields = {};
    modal(document ? 'Данни за сравнението' : 'Ново сравнение', form => {
      fields.title = field(form, 'Заглавие', document?.title, {required: true, maxLength: 250});
      fields.subtitle = field(form, 'Подзаглавие', document?.subtitle, {maxLength: 250});
      fields.date = field(form, 'Дата', document?.date ?? comparisonDate(), {type: 'date', required: true});
      fields.source = field(form, 'Източник', document?.source, {maxLength: 500});
      fields.notes = field(form, 'Бележки', document?.notes, {tag: 'textarea'});
      fields.folderId = field(form, 'Папка', document?.folderId ?? folderId, {tag: 'select', choices: folderChoices(folders)});
      fields.tags = field(form, 'Тагове, разделени със запетая', document?.tags.join(', '), {maxLength: 500});
    }, async () => {
      const values = Object.fromEntries(Object.entries(fields).map(([key, input]) => [key, input.value.trim()]));
      values.title = required(fields.title);
      values.folderId ||= null;
      values.tags = [...new Set(values.tags.split(',').map(tag => tag.trim()).filter(Boolean))];
      const saved = document ? await updateComparison(document.id, current => ({...current, ...values})) :
        await createComparison({...newComparison(values.title, {mode: getMode()}), ...values});
      return () => go(saved.id);
    });
  }

  async function addFromCatalog(articles) {
    if (!articles.length || dialog.open || busy) return;
    try {
      const {documents} = await readComparisons();
      if (dialog.open || busy) return;
      const snapshots = articles.map(snapshotArticle);
      let destination;
      let title;
      modal('Добави към сравнение', form => {
        form.append(node('p', 'muted', 'Маркирани артикули · ' + snapshots.length));
        const options = documents.map(document => [document.id, document.title])
          .sort((a, b) => a[1].localeCompare(b[1], 'bg'));
        destination = field(form, 'Сравнение', '', {tag: 'select', choices: [['', 'Ново сравнение'], ...options]});
        title = field(form, 'Заглавие', '', {required: true, maxLength: 250});
        destination.addEventListener('change', () => {
          title.closest('label').hidden = Boolean(destination.value);
          title.required = !destination.value;
        });
      }, async () => {
        let added = snapshots.length;
        const document = destination.value ?
          await updateComparison(destination.value, current => {
            const result = appendCatalogItems(current, snapshots);
            added = result.added;
            return result.comparison;
          }) :
          await createComparison(newComparison(required(title), {mode: getMode(), items: snapshots}));
        return () => {
          go(document.id);
          notify('Добавени артикули · ' + added);
        };
      }, 'Добави');
    } catch (error) {
      notify(error.message);
    }
  }

  function itemEditor(document, item) {
    const controls = {};
    modal(item ? 'Редактиране на артикул' : 'Ръчен артикул', form => {
      controls.name = field(form, 'Наименование', item?.name, {required: true, maxLength: 500});
      const priceGroup = node('div', 'comparison-fields');
      form.append(priceGroup);
      controls.prices = Object.fromEntries([['gross', 'Единична цена с ДДС'], ['net', 'Единична цена без ДДС'],
        ['unspecified', 'Цена с неуточнен ДДС']].map(([key, label]) => {
        const amount = item?.prices[key];
        return [key, field(priceGroup, label, amount == null ? '' : (amount / 100).toFixed(2), {inputMode: 'decimal', maxLength: 16})];
      }));
      controls.quantity = field(form, 'Количество', (item?.quantityMilli ?? 1000) / 1000, {inputMode: 'decimal', maxLength: 14});
      controls.note = field(form, 'Пояснение', item?.note, {tag: 'textarea'});
      if (item) add(form, 'Премахни от сравнението', () => {
        dialog.close();
        confirmDeletion('Премахване на артикул', item.name, async () => {
          await updateComparison(document.id, current => ({
            ...current, items: current.items.filter(row => row.id !== item.id),
            baselineId: current.baselineId === item.id ? null : current.baselineId,
          }));
          return refresh;
        });
      }, 'back');
    }, async () => {
      const fields = {
        name: required(controls.name),
        prices: Object.fromEntries(Object.entries(controls.prices)
          .map(([key, input]) => [key, input.value.trim() ? eurosToCents(input.value) : null])),
        quantityMilli: parseQuantity(controls.quantity.value),
        note: controls.note.value.trim(),
      };
      await updateComparison(document.id, current => {
        if (!item) return {...current, items: current.items.concat(comparisonItem(fields))};
        if (!current.items.some(row => row.id === item.id)) throw new Error('Артикулът вече е премахнат.');
        return {...current, items: current.items.map(row => row.id === item.id ? {...row, ...fields} : row)};
      });
      return refresh;
    });
  }

  function confirmDeletion(title, message, action) {
    modal(title, form => form.append(node('p', '', message)), action, 'Изтрий');
  }

  function breadcrumbs(target, folders, id) {
    const trail = node('div', 'comparison-breadcrumbs');
    add(trail, 'Всички сравнения', () => go(), 'back');
    for (const folder of folderPath(folders, id)) {
      trail.append(node('span', 'muted', ' / '));
      add(trail, folder.name, () => go(folder.id, true), 'back');
    }
    target.append(trail);
  }

  function renderLibrary(target, {documents, folders}, currentId) {
    const current = folders.find(folder => folder.id === currentId);
    const folderId = current?.id ?? null;
    const actions = node('div', 'actions');
    add(actions, '+ Нова папка', () => folderEditor(folders, folderId));
    add(actions, '+ Ново сравнение', () => comparisonEditor(folders, folderId), '');
    if (current) breadcrumbs(target, folders, current.parentId);
    jsonActions(actions, null, {type: 'comparison', folderId});
    intro(current?.name ?? 'Сравнения', '', actions, target);
    if (current) {
      const folderActions = node('div', 'actions comparison-document-actions');
      add(folderActions, 'Преименувай или премести папката', () => folderEditor(folders, folderId, current), 'back');
      add(folderActions, 'Изтрий папката', () => confirmDeletion('Изтриване на папка',
        'Сравненията и подпапките ще се преместят в родителската папка.', async () => {
          await changeFolder({id: current.id, remove: true});
          return () => go(current.parentId, true);
        }), 'back');
      target.append(folderActions);
    }
    const list = node('ul', 'records panel comparison-library');
    const children = folders.filter(folder => folder.parentId === folderId).sort((a, b) => a.name.localeCompare(b.name, 'bg'));
    const matches = documents.filter(document => document.folderId === folderId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    for (const child of children) {
      const row = node('li');
      add(row, child.name, () => go(child.id, true), 'record-link');
      row.append(node('small', 'muted', 'Папка'));
      list.append(row);
    }
    for (const document of matches) {
      const row = node('li');
      const identity = node('div', 'record-title');
      add(identity, document.title, () => go(document.id), 'record-link');
      if (document.subtitle) identity.append(node('small', 'muted', document.subtitle));
      row.append(identity, node('small', 'muted', [formatDate(document.date), document.items.length + ' артикула']
        .filter(Boolean).join(' · ')));
      list.append(row);
    }
    if (!children.length && !matches.length) target.append(node('p', 'muted',
      'Маркирай артикули в „Търсене“ или „Каталози“ и избери „Добави към сравнение“. За ръчни цени използвай „+ Ново сравнение“.'));
    else target.append(list);
  }

  function renderDocument(target, document, folders) {
    breadcrumbs(target, folders, document.folderId);
    const actions = node('div', 'actions');
    add(actions, '+ Ръчен артикул', () => itemEditor(document), '');
    jsonActions(actions, () => ({type: 'comparison', record: document, folders}),
      {type: 'comparison', folderId: document.folderId});
    intro(document.title, document.subtitle, actions, target);
    const meta = node('div', 'comparison-meta');
    if (document.date) meta.append(node('span', 'muted', formatDate(document.date)));
    if (document.source) meta.append(node('span', 'muted', document.source));
    for (const tag of document.tags) meta.append(node('span', 'comparison-tag', tag));
    if (meta.childElementCount) target.append(meta);
    if (document.notes) target.append(node('p', 'comparison-notes', document.notes));
    const documentActions = node('details', 'comparison-options');
    documentActions.open = actionsOpen;
    documentActions.addEventListener('toggle', () => { if (documentActions.isConnected) actionsOpen = documentActions.open; });
    const rowActions = node('div', 'actions comparison-document-actions');
    add(rowActions, 'Редактирай данните', () => comparisonEditor(folders, document.folderId, document), 'back');
    add(rowActions, 'Копирай', async () => {
      try {
        const copy = await duplicateComparison(document.id);
        go(copy.id);
      } catch (error) { notify(error.message); }
    }, 'back');
    add(rowActions, 'Изтрий сравнението', () => confirmDeletion('Изтриване на сравнение', document.title, async () => {
      await deleteComparison(document.id);
      return () => go(document.folderId, true);
    }), 'back');
    documentActions.append(node('summary', '', 'Действия със сравнението'), rowActions);
    target.append(documentActions);

    async function patch(change) {
      try {
        await updateComparison(document.id, change);
        refresh();
      } catch (error) { notify(error.message); }
    }

    if (!document.items.length) {
      target.append(node('p', 'muted comparison-empty',
        'Добави ръчен артикул или маркирай артикули в търсачката или в каталог.'));
      return;
    }

    const toolbar = node('div', 'comparison-toolbar');
    const mode = field(toolbar, 'ДДС в сравнението', document.mode, {tag: 'select', choices: Object.entries(vatLabels)});
    mode.addEventListener('change', () => patch(current => ({...current, mode: mode.value})));
    const sort = field(toolbar, 'Подреждане на сравнението', document.sort,
      {tag: 'select', choices: Object.entries(comparisonSorts)});
    sort.addEventListener('change', () => patch(current => ({...current, sort: sort.value})));
    if (document.sort === 'manual' && document.items.length > 1) {
      add(toolbar, reorder === document.id ? 'Край на разместването' : 'Размести', () => {
        reorder = reorder === document.id ? null : document.id;
        refresh();
      });
    }
    target.append(toolbar);

    const settings = node('details', 'comparison-options');
    settings.open = calculationsOpen;
    settings.addEventListener('toggle', () => { if (settings.isConnected) calculationsOpen = settings.open; });
    settings.append(node('summary', '', 'Изчисления'));
    const choices = node('div', 'comparison-fields');
    const measure = field(choices, 'Цени в диаграмата', document.measure, {
      tag: 'select', choices: [['unit', 'Единични цени'], ['total', 'Общи цени']],
    });
    measure.addEventListener('change', () => patch(current => ({...current, measure: measure.value})));
    const baseline = field(choices, 'База за сравнение', document.baselineId, {
      tag: 'select', choices: [['', 'Най-ниската положителна цена'], ...document.items.map(item => [item.id, item.name])],
    });
    baseline.addEventListener('change', () => patch(current => ({
      ...current, baselineId: current.items.some(item => item.id === baseline.value) ? baseline.value : null,
    })));
    settings.append(choices);
    const flags = node('div', 'comparison-flags');
    for (const [key, label] of [['totals', 'Количество, единична и обща цена'],
      ['differences', 'Разлика спрямо базовия артикул'], ['spread', 'Разлика между най-евтин и най-скъп']]) {
      const wrapper = node('label', '', label);
      const input = node('input');
      input.type = 'checkbox';
      input.checked = document.visible[key];
      input.setAttribute('aria-label', label);
      wrapper.prepend(input);
      flags.append(wrapper);
      input.addEventListener('change', () => patch(current => ({
        ...current, visible: {...current.visible, [key]: input.checked},
      })));
    }
    settings.append(flags);
    target.append(settings);

    const {rows, baseline: base, spread} = comparisonChart(document);
    if (document.visible.spread) {
      target.append(node('p', 'comparison-spread', spread ?
        'Разлика между най-ниска и най-висока цена · ' + differenceText(spread) : 'Няма положителни съпоставими цени.'));
    }
    if (document.visible.differences && base == null && document.baselineId) {
      target.append(node('p', 'muted', 'Базовият артикул няма съпоставима цена в този режим.'));
    }

    const chart = node('ul', 'comparison-chart');
    for (const [index, result] of rows.entries()) {
      const {item, amount, unit, total, ratio, alternative, difference} = result;
      const row = node('li', 'comparison-row');
      const header = node('div', 'comparison-row-heading');
      const title = button(item.name, () => itemEditor(document, item), 'record-link');
      const value = node('div', 'comparison-price');
      if (amount === 0) value.append(node('strong', '', 'Нулева цена'));
      else if (amount != null) value.append(node('strong', '', formatMoney(amount)));
      else if (unit != null) value.append(node('small', 'muted', 'Сумата е извън допустимия диапазон'));
      else if (alternative) value.append(node('strong', '', formatMoney(alternative.amount)),
        node('small', 'muted', alternative.label + (document.measure === 'total' ? ' · единична' : '')));
      else value.append(node('small', 'muted', 'Липсва цена'));
      header.append(title, value);
      const track = node('div', 'comparison-track');
      track.setAttribute('aria-hidden', 'true');
      const bar = node('span');
      bar.style.width = ratio * 100 + '%';
      track.append(bar);
      row.append(header, track);
      if (item.note) row.append(node('p', 'muted comparison-row-info', item.note));
      if (document.visible.totals) {
        row.append(node('p', 'muted comparison-row-info', 'Количество ' + number.format(item.quantityMilli / 1000) +
          (unit == null ? '' : ' · Единична ' + formatMoney(unit)) + (total == null ? '' : ' · Общо ' + formatMoney(total))));
      }
      if (document.visible.differences && difference) {
        row.append(node('p', 'muted comparison-row-info', 'Спрямо базата · ' + differenceText(difference)));
      }
      if (document.sort === 'manual' && reorder === document.id) {
        const move = node('div', 'comparison-move');
        for (const [step, label, disabled] of [[-1, 'Нагоре', index === 0], [1, 'Надолу', index === rows.length - 1]]) {
          const control = button(label, () => patch(current => ({
            ...current, items: reorderItems(current.items, item.id, step),
          })), 'secondary');
          control.setAttribute('aria-label', label + ' · ' + item.name);
          control.disabled = disabled;
          move.append(control);
        }
        row.append(move);
      }
      chart.append(row);
    }
    target.append(chart);
  }

  async function render(target, parts) {
    const content = node('div', 'comparison-content');
    target.append(content);
    try {
      const library = await readComparisons();
      if (!content.isConnected) return;
      const document = parts[0] !== 'folder' && library.documents.find(item => item.id === parts[0]);
      if (document) renderDocument(content, document, library.folders);
      else renderLibrary(content, library, parts[0] === 'folder' ? parts[1] : null);
    } catch (error) {
      content.append(node('p', 'notice', error.message));
    }
  }

  return {render, addFromCatalog};
}
