import {blockTypes, chartTypes, newStatistic, statisticMatches, statistics} from './statistics.js';
import {comparisonDate} from './comparisons.js';
import {validateNewBlock} from './portable-validator.js';
import {localImage} from './portable-safety.js';
import {renderBlock} from './statistic-render.js';

export function createStatisticsUI({node, button, intro, refresh, notify, jsonActions}) {
  const dialog = node('dialog', 'comparison-dialog statistic-dialog');
  dialog.setAttribute('aria-labelledby', 'stat-dialog-title');
  document.body.append(dialog);
  let busy = false;
  let query = '';
  let editingBlocks = false;
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });

  function field(parent, label, value = '', options = {}) {
    const wrapper = node('label', '', label);
    const input = node(options.tag ?? 'input');
    input.setAttribute('aria-label', label);
    if (options.type) input.type = options.type;
    if (options.choices) input.append(...options.choices.map(([key, text]) => new Option(text, key)));
    if (options.accept) input.accept = options.accept;
    if (options.required) input.required = true;
    if (options.inputMode) input.inputMode = options.inputMode;
    if (options.maxLength) input.maxLength = options.maxLength;
    if (options.type !== 'file') input.value = value ?? '';
    wrapper.append(input);
    parent.append(wrapper);
    return input;
  }

  function go(id = '', folder = false) {
    const hash = '#statistics' + (id ? '/' + (folder ? 'folder/' : '') + id : '');
    if (hash === location.hash) refresh();
    else location.hash = hash;
  }

  function modal(title, build, save, confirmText = 'Запази') {
    const form = node('form');
    const heading = node('h2', '', title);
    heading.id = 'stat-dialog-title';
    form.append(heading);
    build(form);
    const error = node('p', 'notice');
    error.setAttribute('role', 'alert');
    error.hidden = true;
    const actions = node('div', 'actions');
    const cancel = button('Отказ', () => dialog.close(), 'secondary');
    const confirm = node('button', '', confirmText);
    confirm.type = 'submit';
    actions.append(cancel, confirm);
    form.append(error, actions);
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      cancel.disabled = confirm.disabled = true;
      error.hidden = true;
      try {
        const after = await save();
        dialog.close();
        after?.();
      } catch (problem) {
        error.textContent = problem.message;
        error.hidden = false;
      } finally {
        confirm.disabled = cancel.disabled = false;
        busy = false;
      }
    });
    dialog.replaceChildren(form);
    dialog.showModal();
  }

  function path(folders, id) {
    const result = [];
    let item = folders.find(value => value.id === id);
    while (item && !result.includes(item)) {
      result.unshift(item);
      item = folders.find(value => value.id === item.parentId);
    }
    return result;
  }

  function folderOptions(folders, exclude) {
    return [['', 'Без папка'], ...folders.map(folder => [folder.id, path(folders, folder.id)])
      .filter(([, chain]) => !chain.some(folder => folder.id === exclude))
      .map(([id, chain]) => [id, chain.map(folder => folder.name).join(' / ')])
      .sort((a, b) => a[1].localeCompare(b[1], 'bg'))];
  }

  function required(input) {
    const text = input.value.trim();
    if (!text) throw new Error('Въведи стойност в полето „' + input.getAttribute('aria-label') + '“.');
    return text;
  }

  function editFolder(folders, folderId, old) {
    let name;
    let parent;
    modal(old ? 'Настройки на папката' : 'Нова папка', form => {
      name = field(form, 'Име на папката', old?.name, {required: true, maxLength: 250});
      parent = field(form, 'Родителска папка', old ? old.parentId : folderId,
        {tag: 'select', choices: folderOptions(folders, old?.id)});
    }, async () => {
      const result = await statistics.changeFolder({id: old?.id, name: required(name), parentId: parent.value || null});
      return () => go(result.id, true);
    });
  }

  function editDocument(folders, folderId, old) {
    const inputs = {};
    modal(old ? 'Данни за статистиката' : 'Нова статистика', form => {
      inputs.title = field(form, 'Заглавие', old?.title, {required: true, maxLength: 1000});
      inputs.subtitle = field(form, 'Подзаглавие', old?.subtitle, {maxLength: 2000});
      inputs.date = field(form, 'Дата', old?.date ?? comparisonDate(), {type: 'date', required: true});
      inputs.source = field(form, 'Източник', old?.source, {maxLength: 2000});
      inputs.notes = field(form, 'Бележки', old?.notes, {tag: 'textarea', maxLength: 100000});
      inputs.tags = field(form, 'Тагове, разделени със запетая', old?.tags?.join(', '));
      inputs.folderId = field(form, 'Папка', old ? old.folderId : folderId, {tag: 'select', choices: folderOptions(folders)});
    }, async () => {
      const fields = Object.fromEntries(Object.entries(inputs).map(([key, input]) => [key, input.value.trim()]));
      fields.title = required(inputs.title);
      fields.folderId ||= null;
      fields.tags = [...new Set(fields.tags.split(',').map(tag => tag.trim()).filter(Boolean))];
      if (fields.tags.length > 300 || fields.tags.some(tag => [...tag].length > 250)) throw new Error('Таговете трябва да са до 300, по до 250 знака.');
      const saved = old ? await statistics.update(old.id, current => ({...current, ...fields})) :
        await statistics.create({...newStatistic(fields.title), ...fields});
      return () => go(saved.id);
    });
  }

  function valuesEditor(parent, current) {
    const rows = node('div', 'stat-point-fields');
    let index = 0;
    function addPoint(point) {
      index++;
      const item = node('div', 'stat-point-form');
      const label = field(item, 'Наименование ' + index, point?.label, {required: true, maxLength: 2000});
      const value = field(item, 'Стойност ' + index, point?.value, {required: true, inputMode: 'decimal'});
      const color = field(item, 'Цвят ' + index, point?.color, {maxLength: 7});
      color.placeholder = '#D3AD54';
      const picker = field(item, 'Избери цвят ' + index, point?.color ?? '#d3ad54', {type: 'color'});
      picker.oninput = () => { color.value = picker.value; };
      color.oninput = () => { if (/^#[0-9a-f]{6}$/i.test(color.value)) picker.value = color.value; };
      const remove = button('Премахни стойността', () => item.remove(), 'back');
      item.append(remove);
      rows.append(item);
      item.read = () => {
        const raw = required(value).replace(',', '.');
        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw)) {
          throw new Error('Въведи валидна числова стойност.');
        }
        const data = {label: required(label), value: Number(raw)};
        if (color.value.trim()) data.color = color.value.trim();
        return data;
      };
    }
    for (const point of current ?? [null]) addPoint(point);
    parent.append(rows, button('+ Добави стойност', () => addPoint(), 'secondary'));
    return () => [...rows.children].map(item => item.read());
  }

  function editBlock(document, old, defaultType = 'title') {
    let type = old?.type ?? defaultType;
    let read;
    modal(old ? 'Редактиране на блок' : 'Нов блок', form => {
      const selector = old ? null : field(form, 'Вид блок', type, {tag: 'select', choices: Object.entries(blockTypes)});
      const fields = node('div', 'stat-block-fields');
      form.append(fields);
      function build() {
        fields.replaceChildren();
        type = selector?.value ?? old.type;
        if (chartTypes.has(type)) {
          const title = field(fields, 'Заглавие на диаграмата', old?.title, {maxLength: 1000});
          const unit = field(fields, 'Мерна единица', old?.unit, {maxLength: 100});
          unit.placeholder = 'Напр. kWh';
          const values = valuesEditor(fields, old?.values);
          read = () => ({title: title.value.trim(), unit: unit.value.trim(), values: values()});
        } else if (['title', 'subtitle', 'text'].includes(type)) {
          const input = field(fields, 'Текст', old?.text, {tag: type === 'text' ? 'textarea' : 'input', required: true, maxLength: 100000});
          if (type === 'text') fields.append(node('small', 'muted', 'Поддържат се **удебелен**, *курсив*, `код`, списъци с „- “ и [текст](https://адрес).'));
          read = () => ({text: required(input)});
        } else if (type === 'table') {
          const title = field(fields, 'Заглавие на таблицата', old?.title, {maxLength: 1000});
          const originalColumns = old?.columns.join('\t') ?? '';
          const originalRows = old?.rows.map(row => row.map(cell => cell ?? '').join('\t')).join('\n') ?? '';
          const columns = field(fields, 'Колони (разделени с табулация)', originalColumns, {tag: 'textarea', required: true});
          const rows = field(fields, 'Редове (клетките са разделени с табулация)', originalRows, {tag: 'textarea'});
          columns.placeholder = 'Постави заглавния ред от електронна таблица';
          rows.placeholder = 'Постави редове от електронна таблица';
          read = () => ({
            title: title.value.trim(),
            columns: old && originalColumns === columns.value ? old.columns : columns.value.split('\t').map(col => col.trim()),
            rows: old && originalRows === rows.value ? old.rows : rows.value ?
              rows.value.replace(/\r/g, '').split('\n').map(line => line.split('\t')) : [],
          });
        } else if (type === 'image') {
          const alt = field(fields, 'Описание на изображението', old?.alt, {maxLength: 2000});
          const caption = field(fields, 'Надпис', old?.caption, {maxLength: 2000});
          const file = field(fields, 'Локално изображение', '', {type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif'});
          const url = field(fields, 'Външен адрес на изображението', old?.image?.url, {maxLength: 2048});
          fields.append(node('small', 'muted', 'PNG, JPEG, WebP или GIF до 3 MiB. При избран файл се използва локалното изображение.'));
          read = async () => ({
            alt: alt.value.trim(), caption: caption.value.trim(),
            image: file.files[0] ? await localImage(file.files[0]) : url.value.trim() ? {kind: 'external', url: url.value.trim()} :
              old?.image?.kind === 'local' ? old.image : (() => { throw new Error('Избери изображение или въведи адрес.'); })(),
          });
        } else if (type === 'link') {
          const label = field(fields, 'Текст на линка', old?.label, {required: true, maxLength: 2000});
          const url = field(fields, 'Интернет адрес', old?.url, {required: true, maxLength: 2048});
          read = () => ({label: required(label), url: required(url)});
        } else {
          read = () => ({});
        }
      }
      selector?.addEventListener('change', build);
      build();
    }, async () => {
      const block = {id: old?.id ?? crypto.randomUUID(), type, ...await read()};
      await validateNewBlock(block);
      await statistics.update(document.id, current => {
        if (old && !current.blocks.some(item => item.id === old.id)) throw new Error('Блокът вече е изтрит.');
        return {...current, blocks: old ? current.blocks.map(item => item.id === old.id ? block : item) :
          current.blocks.concat(block)};
      });
      return refresh;
    });
  }

  function confirmRemoval(title, description, action) {
    modal(title, form => form.append(node('p', '', description)), action, 'Изтрий');
  }

  function trail(target, folders, id) {
    const links = node('div', 'comparison-breadcrumbs');
    links.append(button('Всички статистики', () => go(), 'back'));
    for (const folder of path(folders, id)) {
      links.append(node('span', 'muted', '/'), button(folder.name, () => go(folder.id, true), 'back'));
    }
    target.append(links);
  }

  function libraryView(target, data, folderId) {
    const current = data.folders.find(folder => folder.id === folderId);
    const id = current?.id ?? null;
    if (current) trail(target, data.folders, current.parentId);
    const actions = node('div', 'actions');
    actions.append(button('+ Нова папка', () => editFolder(data.folders, id), 'secondary'),
      button('+ Нова статистика', () => editDocument(data.folders, id)));
    jsonActions(actions, null, {type: 'statistic', folderId: id});
    intro(current?.name ?? 'Статистики', '', actions, target);
    if (current) {
      target.append(button('Преименувай или премести папката', () => editFolder(data.folders, id, current), 'back'),
        button('Изтрий папката', () => confirmRemoval('Изтриване на папка', 'Документите и подпапките ще се преместят в родителската папка.', async () => {
          await statistics.changeFolder({id, remove: true});
          return () => go(current.parentId, true);
        }), 'back'));
    }
    const search = node('div', 'search-field panel');
    search.setAttribute('role', 'search');
    search.hidden = !data.documents.length;
    if (search.hidden) query = '';
    const input = node('input');
    input.type = 'search';
    input.setAttribute('aria-label', 'Търси статистики');
    input.placeholder = 'Търси по заглавие и съдържание';
    input.value = query;
    search.append(input);
    const list = node('ul', 'records panel comparison-library');
    const empty = node('p', 'muted comparison-empty');
    empty.setAttribute('role', 'status');
    const redraw = () => {
      query = input.value;
      list.replaceChildren();
      for (const child of data.folders.filter(folder => !query.trim() && folder.parentId === id)
        .sort((a, b) => a.name.localeCompare(b.name, 'bg'))) {
        const row = node('li');
        row.append(button(child.name, () => go(child.id, true), 'record-link'), node('small', 'muted', 'Папка'));
        list.append(row);
      }
      for (const document of data.documents.filter(document => (query.trim() || (document.folderId ?? null) === id) &&
        statisticMatches(document, query)).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
        const row = node('li');
        const name = node('div', 'record-title');
        name.append(button(document.title, () => go(document.id), 'record-link'));
        if (document.subtitle) name.append(node('small', 'muted', document.subtitle));
        const trail = path(data.folders, document.folderId).map(folder => folder.name).join(' / ');
        row.append(name, node('small', 'muted', [document.date, query.trim() ? trail : ''].filter(Boolean).join(' · ')));
        list.append(row);
      }
      list.hidden = !list.childElementCount;
      empty.hidden = Boolean(list.childElementCount);
      empty.textContent = query.trim() ? 'Няма съвпадащи документи.' : 'Все още няма статистики в тази папка.';
    };
    input.addEventListener('input', redraw);
    redraw();
    if (!data.documents.length) target.append(node('p', 'muted',
      'Създай статистика с „+ Нова статистика“, после добави таблица, диаграма или текст. Можеш също да импортираш готов документ с JSON.'));
    target.append(search, list, empty);
    if (!data.documents.length && !list.childElementCount) empty.hidden = true;
  }

  function documentView(target, document, folders) {
    trail(target, folders, document.folderId);
    const actions = node('div', 'actions');
    actions.append(button('+ Добави блок', () => editBlock(document)),
      button(editingBlocks ? 'Готово с блоковете' : 'Редактирай блоковете', () => {
        editingBlocks = !editingBlocks;
        refresh();
      }, 'secondary'));
    jsonActions(actions, () => ({type: 'statistic', record: document, folders}), {type: 'statistic', folderId: document.folderId});
    intro(document.title, document.subtitle, actions, target);
    const meta = node('div', 'comparison-meta');
    if (document.date) meta.append(node('span', 'muted', document.date.split('-').reverse().join('.')));
    if (document.source) meta.append(node('span', 'muted', document.source));
    for (const tag of document.tags) meta.append(node('span', 'comparison-tag', tag));
    target.append(meta);
    if (document.notes) target.append(node('p', 'comparison-notes', document.notes));
    const details = node('details', 'comparison-options');
    const operations = node('div', 'actions comparison-document-actions');
    operations.append(button('Редактирай данните', () => editDocument(folders, document.folderId, document), 'back'),
      button('Копирай статистиката', async () => {
        try { go((await statistics.copy(document.id)).id); } catch (error) { notify(error.message); }
      }, 'back'), button('Изтрий статистиката', () => confirmRemoval('Изтриване на статистика', document.title, async () => {
        await statistics.delete(document.id);
        return () => go(document.folderId, true);
      }), 'back'));
    details.append(node('summary', '', 'Действия със статистиката'), operations);
    target.append(details);
    if (!document.blocks.length) target.append(node('p', 'muted comparison-empty', 'Добави първия блок.'));
    async function change(block, action) {
      try {
        await statistics.update(document.id, current => {
          const blocks = [...current.blocks];
          const index = blocks.findIndex(item => item.id === block.id);
          if (index < 0) throw new Error('Блокът вече е изтрит.');
          action(blocks, index);
          return {...current, blocks};
        });
        refresh();
      } catch (error) { notify(error.message); }
    }
    for (const [index, block] of document.blocks.entries()) {
      const section = node('section', 'stat-block');
      section.dataset.blockType = block.type;
      section.append(renderBlock(node, block));
      if (editingBlocks) {
        const controls = node('div', 'actions comparison-document-actions stat-block-actions');
        const up = button('↑', () => change(block, (blocks, i) => {
          if (i > 0) [blocks[i - 1], blocks[i]] = [blocks[i], blocks[i - 1]];
        }), 'secondary');
        const down = button('↓', () => change(block, (blocks, i) => {
          if (i < blocks.length - 1) [blocks[i + 1], blocks[i]] = [blocks[i], blocks[i + 1]];
        }), 'secondary');
        up.setAttribute('aria-label', 'Блок ' + (index + 1) + ' нагоре');
        down.setAttribute('aria-label', 'Блок ' + (index + 1) + ' надолу');
        up.disabled = index === 0;
        down.disabled = index === document.blocks.length - 1;
        controls.append(button('Редактирай блок ' + (index + 1), () => editBlock(document, block), 'back'),
          button('Копирай блок ' + (index + 1), () => change(block, (blocks, i) =>
            blocks.splice(i + 1, 0, {...blocks[i], id: crypto.randomUUID()})), 'back'), up, down,
          button('Изтрий блок ' + (index + 1), () =>
            confirmRemoval('Изтриване на блок', blockTypes[block.type], async () => {
              await statistics.update(document.id, current => ({...current, blocks: current.blocks.filter(item => item.id !== block.id)}));
              return refresh;
            }), 'back'));
        section.append(controls);
      }
      target.append(section);
    }
  }

  async function render(target, parts) {
    const view = node('div', 'comparison-content statistics-content');
    target.append(view);
    try {
      const data = await statistics.read();
      if (!view.isConnected) return;
      const record = parts[0] !== 'folder' && data.documents.find(item => item.id === parts[0]);
      if (record) documentView(view, record, data.folders);
      else libraryView(view, data, parts[0] === 'folder' ? parts[1] : null);
    } catch (error) {
      if (view.isConnected) view.append(node('p', 'notice', error.message));
    }
  }

  return {render};
}
