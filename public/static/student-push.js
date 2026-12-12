(() => {
  'use strict';
  const token = /^\/s\/([\w-]+)\/?$/.exec(location.pathname)?.[1];
  if (!token) return;
  const scope = '/s/' + token + '/';
  const manifest = document.createElement('link');
  manifest.rel = 'manifest';
  manifest.href = scope + 'manifest.webmanifest';
  document.head.append(manifest);

  const dialog = document.querySelector('.student-push-dialog');
  const button = document.querySelector('.student-push-open');
  const form = dialog.querySelector('form');
  const status = form.querySelector('[role=status]');
  const choices = [...form.querySelectorAll('input')];
  const save = form.querySelector('[type=submit]');
  const ios = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  let registration, subscription, key;

  function setDisabled(disabled) {
    save.disabled = disabled;
    for (const choice of choices) choice.disabled = disabled;
  }
  function showEvents(events) {
    for (const choice of choices) choice.checked = events.includes(choice.value);
  }
  async function request(body) {
    const response = await fetch('/api/s/' + token + '/push', {
      method: 'POST', credentials: 'omit',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Не удалось сохранить уведомления.');
    return result;
  }
  function waitForActivation(worker) {
    if (!worker) throw new Error('Не удалось подготовить уведомления.');
    if (worker.state === 'activated') return Promise.resolve();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish('Не удалось подготовить уведомления.'), 8000);
      function finish(error) {
        clearTimeout(timer);
        worker.removeEventListener('statechange', check);
        if (error) reject(new Error(error));
        else resolve();
      }
      function check() {
        if (worker.state === 'activated') finish();
        if (worker.state === 'redundant') finish('Не удалось подготовить уведомления.');
      }
      worker.addEventListener('statechange', check);
      check();
    });
  }
  button.addEventListener('click', async () => {
    if (dialog.open) return;
    dialog.showModal();
    setDisabled(true);
    if (ios && !matchMedia('(display-mode: standalone)').matches && !navigator.standalone) {
      status.textContent = 'На iPhone или iPad откройте эту страницу в Safari, выберите «Поделиться» → «На экран Домой», затем откройте кабинет с экрана Домой.';
      return;
    }
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      status.textContent = 'В этом браузере уведомления недоступны.';
      return;
    }
    status.textContent = 'Загружаем настройки…';
    try {
      registration = (await navigator.serviceWorker.getRegistrations()).find(r => new URL(r.scope).pathname === scope);
      subscription = registration ? await registration.pushManager.getSubscription() : null;
      const initial = await request({ endpoint: subscription?.endpoint });
      key = initial.key;
      showEvents(initial.events);
      status.textContent = Notification.permission === 'denied' ? 'Чтобы снова получать уведомления, разрешите их в настройках браузера.' : '';
      setDisabled(false);
    } catch (error) {
      status.textContent = error.message || 'Не удалось загрузить настройки.';
    }
  });
  dialog.querySelector('[data-close]').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const events = choices.filter(choice => choice.checked).map(choice => choice.value);
    setDisabled(true);
    try {
      if (events.length) {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') throw new Error('Разрешите уведомления в браузере, чтобы включить выбранные пункты.');
        if (!subscription) {
          registration = await navigator.serviceWorker.register(scope + 'sw.js', { scope });
          await waitForActivation(registration.active || registration.installing || registration.waiting);
          const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
        }
      }
      if (subscription) {
        const result = await request({ subscription: subscription.toJSON(), events });
        showEvents(result.events);
        if (!events.length) {
          await subscription.unsubscribe().catch(() => {});
          subscription = null;
        }
      }
      status.textContent = events.length ? 'Настройки сохранены.' : 'Уведомления на этом устройстве выключены.';
    } catch (error) {
      status.textContent = error.message || 'Не удалось сохранить уведомления.';
    } finally {
      setDisabled(false);
    }
  });
})();
