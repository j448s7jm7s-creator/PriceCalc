import {encodeBackup, inspectBackup, readBackupStores, replaceBackupStores} from './backup.js';
import {maxBackupBytes} from './backup-zip.js';

export function backupSettings(target, {node, button, notify, onRestore}) {
  const section = node('section', 'panel json-downloads backup-settings');
  section.append(node('h2', '', 'Резервно копие'));
  const actions = node('div', 'actions');
  const download = button('Изтегли резервно копие (ZIP)', async () => {
    download.disabled = true;
    try {
      const bytes = await encodeBackup(await readBackupStores());
      const url = URL.createObjectURL(new Blob([bytes], {type: 'application/zip'}));
      const link = node('a');
      link.href = url;
      link.download = 'TheRepository-backup-' + new Date().toISOString().replaceAll(':', '-').slice(0, 19) + '.zip';
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      notify('Резервното копие е изтеглено.');
    } catch (problem) {
      notify(problem.message);
    } finally {
      download.disabled = false;
    }
  }, 'secondary');
  actions.append(download, button('Възстанови от ZIP', openRestore, 'secondary'));
  section.append(actions, node('p', 'muted', 'ZIP файлът съдържа локалните каталози, документи, изображения и настройки.'));
  target.append(section);

  function openRestore() {
    const dialog = node('dialog', 'comparison-dialog backup-dialog');
    const form = node('form');
    const heading = node('h2', '', 'Възстановяване от ZIP');
    heading.id = 'backup-title';
    dialog.setAttribute('aria-labelledby', heading.id);
    const input = node('input');
    input.type = 'file';
    input.accept = '.zip,application/zip';
    input.setAttribute('aria-label', 'Резервно копие ZIP');
    const label = node('label', '', 'Резервно копие ZIP');
    label.append(input);
    const status = node('p', 'muted');
    status.setAttribute('role', 'status');
    status.hidden = true;
    const preview = node('div', 'backup-preview');
    const buttons = node('div', 'actions');
    const cancel = button('Отказ', () => { if (!working) dialog.close(); }, 'secondary');
    const restore = node('button', '', 'Замени локалните данни');
    restore.type = 'submit';
    restore.disabled = true;
    buttons.append(cancel, restore);
    form.append(heading, label, status, preview, buttons);
    dialog.append(form);
    document.body.append(dialog);
    dialog.showModal();
    let candidate;
    let revision = 0;
    let working = false;

    function message(text) {
      status.textContent = text;
      status.hidden = !text;
    }

    input.addEventListener('change', async () => {
      const request = ++revision;
      candidate = undefined;
      restore.disabled = true;
      preview.replaceChildren();
      const file = input.files[0];
      if (!file) {
        message('');
        return;
      }
      message('Проверка на ZIP файла и SHA-256…');
      try {
        if (file.size > maxBackupBytes) throw new Error('Резервното копие трябва да е до 128 MiB.');
        const incoming = await inspectBackup(new Uint8Array(await file.arrayBuffer()));
        if (request !== revision || !dialog.open) return;
        candidate = incoming;
        const info = node('ul');
        for (const [store, title] of [['catalogs', 'Каталози'], ['articles', 'Артикули'],
          ['comparisons', 'Сравнения'], ['statistics', 'Статистики']]) {
          info.append(node('li', '', title + ' · ' + incoming.counts[store]));
        }
        const date = new Date(incoming.createdAt).toLocaleString('bg-BG');
        preview.append(node('strong', '', 'Резервно копие от ' + date), info,
          node('p', 'muted', 'Възстановяването ще замени текущите локални данни с данните от това копие.'));
        message('Проверката SHA-256 е успешна.');
        restore.disabled = false;
      } catch (problem) {
        if (request === revision && dialog.open) message(problem.message || 'Резервното копие не може да бъде прочетено.');
      }
    });
    dialog.addEventListener('cancel', event => { if (working) event.preventDefault(); });
    dialog.addEventListener('close', () => dialog.remove(), {once: true});
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (!candidate || working || restore.disabled) return;
      working = true;
      input.disabled = cancel.disabled = restore.disabled = true;
      try {
        await replaceBackupStores(candidate.records);
        dialog.close();
        await onRestore();
        notify('Данните са възстановени от резервното копие.');
      } catch (problem) {
        if (dialog.open) {
          input.disabled = cancel.disabled = false;
          restore.disabled = false;
          message(problem.message || 'Възстановяването е прекъснато.');
        } else notify(problem.message);
      } finally {
        working = false;
      }
    });
  }
}
