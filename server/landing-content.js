'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { invalid } = require('./archive');

const template = fs.readFileSync(path.join(__dirname, '../public/landing.html'), 'utf8');
const marker = /<!--edit:([a-z0-9-]+):(\d+)-->([\s\S]*?)<!--\/edit-->/g;
const entities = {'&amp;':'&', '&lt;':'<', '&gt;':'>', '&quot;':'"', '&#39;':"'", '&nbsp;':'\u00a0'};
const fields = new Map();
for (const [, key, max, raw] of template.matchAll(marker)) {
  const field = { value:raw.replace(/&(?:amp|lt|gt|quot|nbsp|#39);/g, entity=>entities[entity]), max:Number(max) };
  const existing = fields.get(key);
  if (existing && (existing.value !== field.value || existing.max !== field.max)) {
    throw new Error('Разные исходные значения поля ' + key);
  }
  fields.set(key, field);
}

const escapeText = text => text.replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function valueFor(overrides, key) {
  return typeof overrides[key] === 'string' ? overrides[key] : fields.get(key).value;
}

function render(overrides = {}, editing = false) {
  let html = template.replace(marker, (_, key, max, raw) => {
    const text = valueFor(overrides, key);
    if (!editing) return text === fields.get(key).value ? raw : escapeText(text).replace(/\n/g, '<br>');
    return `<span class="landing-edit-field" data-edit-key="${key}" data-edit-max="${max}" role="button" tabindex="0"${text ? '' : ' data-empty'}>${escapeText(text)}</span>`;
  });
  if (Date.now() >= Date.parse('2027-01-11T00:00:00+03:00')) {
    html = html.replace(/<!--january-intensive-->[\s\S]*?<!--\/january-intensive-->/, '');
  }
  if (!editing) return html;
  html = html.replace('</head>', '<link rel="stylesheet" href="/static/landing-editor.css">\n</head>');
  html = html.replace('<body id="top">', `<body id="top" class="landing-edit-mode">
<aside class="landing-editor-bar" aria-label="Редактор главной страницы">
  <div class="landing-editor-top">
    <div><strong>Редактор главной страницы</strong><p id="landing-editor-status" role="status">Нажмите на выделенный текст, чтобы изменить его.</p></div>
    <div class="landing-editor-actions">
      <a href="/t/">К журналу</a><a href="#group-alpha">Карточки групп</a><a href="/" target="_blank" rel="noopener">Открыть сайт ↗</a>
      <button id="landing-editor-discard" type="button" disabled>Отменить правки</button>
      <button id="landing-editor-save" type="button" disabled>Опубликовать изменения</button>
    </div>
  </div>
</aside>`);
  html = html.replace('</body>', `<dialog class="landing-editor-dialog" id="landing-editor-dialog" aria-labelledby="landing-editor-dialog-title">
  <form method="dialog" id="landing-editor-form">
    <h2 id="landing-editor-dialog-title">Изменить текст</h2>
    <label for="landing-editor-text">Текст на странице</label>
    <textarea id="landing-editor-text" rows="6"></textarea>
    <p id="landing-editor-dialog-hint" class="landing-editor-hint"></p>
    <div class="landing-editor-dialog-actions">
      <button type="button" id="landing-editor-cancel">Отмена</button>
      <button type="submit">Применить</button>
    </div>
  </form>
</dialog>
<script src="/static/landing-editor.js" defer></script>
</body>`);
  return html;
}

function update(overrides, changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) throw invalid('Нужны изменения текста.');
  const next = Object.assign(Object.create(null), overrides);
  for (const [key, change] of Object.entries(changes)) {
    const field = fields.get(key);
    if (!field || !change || typeof change.before !== 'string' || typeof change.value !== 'string') {
      throw invalid('Неизвестное поле или неверный текст.');
    }
    if (change.before !== valueFor(overrides, key)) {
      throw Object.assign(new Error('Этот текст уже был изменён. Обновите редактор, чтобы увидеть опубликованную версию.'), {status:409});
    }
    const value = change.value.replace(/\r\n?/g, '\n').trim();
    if (value.length > field.max || (field.max <= 160 && value.includes('\n')) || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
      throw invalid('Проверьте длину и формат текста.');
    }
    if (value === field.value) delete next[key];
    else next[key] = value;
  }
  return next;
}

module.exports = { render, update };
