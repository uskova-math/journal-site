(() => {
  'use strict';

  const fields = new Map();
  for (const element of document.querySelectorAll('[data-edit-key]')) {
    const key = element.dataset.editKey;
    if (!fields.has(key)) {
      fields.set(key, {base:element.textContent, value:element.textContent, max:Number(element.dataset.editMax), elements:[]});
    }
    fields.get(key).elements.push(element);
    if (!element.textContent) element.setAttribute('aria-label', 'Добавить текст');
  }
  const status = document.getElementById('landing-editor-status');
  const save = document.getElementById('landing-editor-save');
  const discard = document.getElementById('landing-editor-discard');
  const dialog = document.getElementById('landing-editor-dialog');
  const form = document.getElementById('landing-editor-form');
  const input = document.getElementById('landing-editor-text');
  const hint = document.getElementById('landing-editor-dialog-hint');
  let editing = null, saving = false;

  function changes() {
    return [...fields.entries()].filter(([, field])=>field.value !== field.base);
  }
  function refreshField(field) {
    for (const element of field.elements) {
      element.textContent = field.value;
      element.toggleAttribute('data-changed', field.value !== field.base);
      element.toggleAttribute('data-empty', !field.value);
      if (field.value) element.removeAttribute('aria-label');
      else element.setAttribute('aria-label', 'Добавить текст');
    }
  }
  function refreshToolbar(message, error = false) {
    const dirty = changes().length;
    status.textContent = message || (dirty ? `Изменено текстов: ${dirty}. Нажмите «Опубликовать изменения».` : 'Нажмите на выделенный текст, чтобы изменить его.');
    status.toggleAttribute('data-error', error);
    save.disabled = saving || !dirty;
    discard.disabled = saving || !dirty;
    save.textContent = saving ? 'Публикую…' : 'Опубликовать изменения';
  }
  function openEditor(element) {
    if (saving || dialog.open) return;
    editing = fields.get(element.dataset.editKey);
    input.value = editing.value;
    input.maxLength = editing.max;
    input.rows = editing.max <= 160 ? 2 : 6;
    input.setCustomValidity('');
    hint.textContent = `До ${editing.max} символов.` + (editing.max <= 160 ? ' Одна строка.' : '') + (editing.elements.length > 1 ? ' Изменение отобразится во всех карточках с этим текстом.' : '');
    dialog.showModal();
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  document.addEventListener('click', event => {
    const element = event.target.closest('[data-edit-key]');
    if (!element) return;
    event.preventDefault();
    event.stopPropagation();
    openEditor(element);
  }, true);
  document.addEventListener('keydown', event => {
    const element = event.target.closest('[data-edit-key]');
    if (!element || !['Enter',' '].includes(event.key)) return;
    event.preventDefault();
    openEditor(element);
  });
  input.addEventListener('input', ()=>input.setCustomValidity(''));
  document.getElementById('landing-editor-cancel').addEventListener('click', ()=>dialog.close());
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!editing) return;
    const value = input.value.replace(/\r\n?/g, '\n').trim();
    if (editing.max <= 160 && value.includes('\n')) {
      input.setCustomValidity('Укажите текст в одну строку.');
      input.reportValidity();
      return;
    }
    editing.value = value;
    refreshField(editing);
    dialog.close();
    refreshToolbar();
  });
  discard.addEventListener('click', () => {
    for (const [, field] of changes()) {
      field.value = field.base;
      refreshField(field);
    }
    refreshToolbar('Неопубликованные правки отменены.');
  });
  save.addEventListener('click', async () => {
    if (saving) return;
    const edited = changes();
    if (!edited.length) return;
    saving = true;
    refreshToolbar('Публикую изменения…');
    try {
      const body = Object.fromEntries(edited.map(([key, field])=>[key,{before:field.base,value:field.value}]));
      const response = await fetch('/api/landing-content', {
        method:'PATCH',credentials:'same-origin',headers:{'Content-Type':'application/json','X-Journal':'1'},
        body:JSON.stringify({changes:body}),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || 'Не удалось сохранить текст.');
      for (const [, field] of edited) {
        field.base = field.value;
        refreshField(field);
      }
      refreshToolbar('Изменения опубликованы на сайте.');
    } catch (error) {
      refreshToolbar(error.message || 'Не удалось опубликовать. Попробуйте ещё раз.', true);
    } finally {
      saving = false;
      save.disabled = !changes().length;
      discard.disabled = !changes().length;
      save.textContent = 'Опубликовать изменения';
    }
  });
  window.addEventListener('beforeunload', event => {
    if (changes().length) { event.preventDefault(); event.returnValue = ''; }
  });
  refreshToolbar();
})();
