import {appVersion} from './release-version.js';

export function setupUpdates({node, button, onReady, onUnavailable}) {
  const box = node('div', 'update-notice');
  box.hidden = true;
  const announcement = node('span', '', 'Налична е нова версия на TheRepository.');
  announcement.setAttribute('role', 'status');
  box.append(announcement, button('Обнови TheRepository', activate));
  document.querySelector('#screen').before(box);

  let registration;
  let controller = navigator.serviceWorker?.controller;
  let activatedElsewhere = false;
  let reloadRequested = false;
  let checking = false;
  let status = '';
  let settingsMessage;
  let settingsButton;
  const observed = new WeakSet();

  function report(message) {
    status = message;
    if (settingsMessage) settingsMessage.textContent = message;
    if (settingsButton) settingsButton.disabled = checking;
  }

  function showUpdate() {
    box.hidden = false;
    report('Налична е нова версия.');
  }

  function activate() {
    if (activatedElsewhere) {
      location.reload();
    } else if (registration?.waiting) {
      reloadRequested = true;
      box.querySelector('button').disabled = true;
      announcement.textContent = 'TheRepository се обновява…';
      registration.waiting.postMessage({type: 'PRICECALC_ACTIVATE_RELEASE'});
    }
  }

  function watch(worker) {
    if (!worker || observed.has(worker)) return;
    observed.add(worker);
    worker.addEventListener('statechange', () => {
      if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdate();
      if (worker.state === 'redundant' && controller && !registration.waiting && !activatedElsewhere) {
        report('Новата версия не можа да се изтегли. Текущата версия остава достъпна.');
      }
    });
  }

  async function check() {
    if (!registration || checking) return;
    if (registration.waiting || activatedElsewhere) {
      showUpdate();
      return;
    }
    checking = true;
    report('Проверка за обновяване…');
    try {
      await registration.update();
      watch(registration.installing);
      if (registration.waiting || activatedElsewhere) showUpdate();
      else if (registration.installing) report('Изтегляне на новата версия…');
      else report('Използваш последната налична версия.');
    } catch {
      report('Не може да се провери за обновяване. Провери интернет връзката.');
    } finally {
      checking = false;
      if (settingsButton) settingsButton.disabled = false;
    }
  }

  function render(target) {
    const section = node('section', 'panel json-downloads update-settings');
    section.append(node('h2', '', 'Версия на приложението'));
    const controls = node('div', 'actions');
    controls.append(node('strong', '', 'TheRepository ' + appVersion));
    settingsButton = button('Провери за обновяване', check, 'secondary');
    settingsButton.disabled = !registration || checking;
    controls.append(settingsButton);
    settingsMessage = node('p', 'muted', status);
    settingsMessage.setAttribute('role', 'status');
    section.append(controls, settingsMessage);
    target.append(section);
  }

  if (!('serviceWorker' in navigator)) {
    report('Обновяванията и офлайн режимът изискват HTTPS.');
    onUnavailable(true);
    return {render};
  }

  navigator.serviceWorker.addEventListener('controllerchange', () => {
    const previous = controller;
    controller = navigator.serviceWorker.controller;
    if (!previous || !controller || previous === controller) return;
    if (reloadRequested) {
      location.reload();
      return;
    }
    activatedElsewhere = true;
    showUpdate();
  });

  navigator.serviceWorker.register('./sw.js', {updateViaCache: 'none'}).then(worker => {
    registration = worker;
    if (settingsButton) settingsButton.disabled = false;
    watch(worker.installing);
    worker.addEventListener('updatefound', () => watch(worker.installing));
    if (worker.waiting && controller) showUpdate();
    return navigator.serviceWorker.ready;
  }).then(onReady).catch(() => {
    report('Обновяванията са недостъпни.');
    onUnavailable(false);
  });

  return {render};
}
