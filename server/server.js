'use strict';
/*
 * Журнал групп — сервер сайта.
 * Без внешних зависимостей: только встроенные модули Node.js (22.13+ / 24).
 *
 *   DATA_DIR  — где лежат база и файлы (по умолчанию ./data)
 *   PORT      — порт (по умолчанию 3000)
 *   HOST      — адрес (по умолчанию 127.0.0.1, снаружи сайт открывает Caddy)
 *
 *   node server/server.js                 — запустить сайт
 *   node server/server.js set-password    — задать пароль учителя (читает из stdin)
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { readZip, invalid } = require('./archive');
const { DatabaseSync } = require('node:sqlite');
const push = require('./push');
const { writeJson, createBackup } = require('./backup');
const { readAdvancedCollection } = require('./advanced-collection');
const { egeTheme, advancedInfo } = require('./practice-topics');
const totp = require('./totp');
const variantProgress = require('../public/static/variant-progress');
const landingContent = require('./landing-content');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const PRACTICE_BANK = 'practice-bank';
const FILES_DIR = path.join(DATA_DIR, 'files');
const CONFIG_PATH = path.join(DATA_DIR, 'config.json');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST || '127.0.0.1';
fs.mkdirSync(FILES_DIR, { recursive: true });

/* ---------- настройки и пароль ---------- */
function loadConfig() { try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (e) { if(e.code==='ENOENT')return {}; throw e; } }
function saveConfig(c) { c.sessionVersion=crypto.randomUUID(); writeJson(CONFIG_PATH,c); }
function setPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(pw, salt, 64).toString('hex');
  const c = loadConfig(); c.salt = salt; c.hash = hash; saveConfig(c);
}
function checkPassword(pw, c) {
  if (!c.hash || typeof pw !== 'string') return false;
  const h = crypto.scryptSync(pw, c.salt, 64);
  const want = Buffer.from(c.hash, 'hex');
  return h.length === want.length && crypto.timingSafeEqual(h, want);
}

if (process.argv[2] === 'setup-2fa' || process.argv[2] === 'disable-2fa') {
  const c=loadConfig();
  if (!c.hash) throw new Error('Сначала задайте пароль преподавателя.');
  if (process.argv[2] === 'disable-2fa') {
    delete c.totp; saveConfig(c); console.log('Второй фактор отключён. Войдите заново.'); return;
  }
  const secret=totp.newSecret();
  console.log('Добавьте вручную в приложение-аутентификатор: HelenMath, ключ '+secret+', по времени, 6 цифр.');
  const rl=require('node:readline').createInterface({input:process.stdin,output:process.stdout});
  rl.question('Введите текущий код для подтверждения: ',answer=>{
    rl.close();
    if(totp.matchingStep(secret,answer.trim())===null){console.error('Код не подошёл.');process.exitCode=1;return;}
    const config=loadConfig(); config.totp=secret; saveConfig(config); console.log('Вход по паролю и коду включён.');
  });
  return;
}
if (process.argv[2] === 'set-password') {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', d => { input += d; });
  process.stdin.on('end', () => {
    const pw = input.replace(/[\r\n]+$/, '');
    if (pw.length < 6) { console.error('Пароль должен быть не короче 6 символов.'); process.exit(1); }
    setPassword(pw);
    console.log('Пароль учителя сохранён.');
    process.exit(0);
  });
  return;
}

/* ---------- база ---------- */
const db = new DatabaseSync(path.join(DATA_DIR, 'journal.db'));
push.init(DATA_DIR);
db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  CREATE TABLE IF NOT EXISTS docs (
    coll TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, updated INTEGER NOT NULL,
    PRIMARY KEY (coll, id));
  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, created INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS student_links (
    student_id TEXT PRIMARY KEY, token TEXT NOT NULL UNIQUE, created INTEGER NOT NULL);
`);
try { db.exec('ALTER TABLE files ADD COLUMN owner TEXT'); } catch { /* уже есть */ }
if (!db.prepare('PRAGMA table_info(sessions)').all().some(col=>col.name==='auth_version'))
  db.exec('ALTER TABLE sessions ADD COLUMN auth_version TEXT');
db.exec('CREATE TABLE IF NOT EXISTS totp_steps (version TEXT PRIMARY KEY, step INTEGER NOT NULL)');
const Q = {
  list: db.prepare('SELECT id, data, updated FROM docs WHERE coll = ?'),
  get: db.prepare('SELECT data FROM docs WHERE coll = ? AND id = ?'),
  put: db.prepare('INSERT INTO docs (coll, id, data, updated) VALUES (?, ?, ?, ?) ON CONFLICT(coll, id) DO UPDATE SET data = excluded.data, updated = excluded.updated'),
  del: db.prepare('DELETE FROM docs WHERE coll = ? AND id = ?'),
  delColl: db.prepare('DELETE FROM docs WHERE coll = ?'),
  fileAdd: db.prepare('INSERT OR REPLACE INTO files (id, name, mime, size, created, owner) VALUES (?, ?, ?, ?, ?, ?)'),
  fileRecent: db.prepare('SELECT COUNT(*) AS n FROM files WHERE owner = ? AND created > ?'),
  fileGet: db.prepare('SELECT * FROM files WHERE id = ?'),
  fileDel: db.prepare('DELETE FROM files WHERE id = ?'),
  sesAdd: db.prepare('INSERT INTO sessions (token, created, auth_version) VALUES (?, ?, ?)'),
  sesGet: db.prepare('SELECT created,auth_version FROM sessions WHERE token = ?'),
  sesDel: db.prepare('DELETE FROM sessions WHERE token = ?'),
  sesOld: db.prepare('DELETE FROM sessions WHERE created < ?'),
  linkBySid: db.prepare('SELECT token FROM student_links WHERE student_id = ?'),
  linkByTok: db.prepare('SELECT student_id FROM student_links WHERE token = ?'),
  linkAll: db.prepare('SELECT student_id, token FROM student_links'),
  linkPut: db.prepare('INSERT INTO student_links (student_id, token, created) VALUES (?, ?, ?) ON CONFLICT(student_id) DO UPDATE SET token = excluded.token, created = excluded.created'),
};
const { createInteractives, maxPack } = require('./interactives');
const interactives = createInteractives({ allDocs, getDoc, putDoc });
const COLLS = new Set(['groups', 'lessons', 'submissions', 'catalogs', 'variants', 'attempts', 'settings', 'vscores']);
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CABINET_SETTINGS = 'student-cabinet';
const LANDING_SETTINGS = 'landing-content';
function allDocs(coll) { return Q.list.all(coll).map(r => ({ id: r.id, data: JSON.parse(r.data), updated: r.updated })); }
function getDoc(coll, id) { const r = Q.get.get(coll, id); return r ? JSON.parse(r.data) : null; }
function putDoc(coll, id, data) { Q.put.run(coll, id, JSON.stringify(data), Date.now()); }

function isPlain(o) { return o && typeof o === 'object' && !Array.isArray(o); }
function landingOverrides() {
  const texts = getDoc('settings', LANDING_SETTINGS)?.texts;
  return isPlain(texts) ? texts : {};
}
function merge(target, src) {
  for (const k of Object.keys(src)) {
    if (['__proto__','constructor','prototype'].includes(k)) throw Object.assign(new Error('Недопустимое поле.'),{status:400});
    const v = src[k];
    if (isPlain(v) && isPlain(target[k])) merge(target[k], v);
    else target[k] = v;
  }
  return target;
}

/* ---------- http-помощники ---------- */
const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'SAMEORIGIN',
};
function send(res, code, body, headers) {
  res.writeHead(code, Object.assign({}, SEC_HEADERS, headers || {}));
  res.end(body);
}
function json(res, code, obj) {
  send(res, code, JSON.stringify(obj), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
}
function redirect(res, to) { send(res, 302, '', { Location: to }); }
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(Object.assign(new Error('too_large'), { status: 413 })); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function readJson(req, limit = 2 * 1024 * 1024) {
  const b = await readBody(req, limit);
  try { return JSON.parse(b.toString('utf8') || '{}'); } catch { throw Object.assign(new Error('bad_json'), { status: 400 }); }
}
function cookies(req) {
  const out = Object.create(null);
  (req.headers.cookie || '').split(';').forEach(p => {
    const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = p.slice(i + 1).trim();
  });
  return out;
}
function isHttps(req) { return req.headers['x-forwarded-proto'] === 'https'; }
function token(n) { return crypto.randomBytes(n).toString('base64url'); }

const MIME_BY_EXT = { '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };
function sendStatic(res, file, extraHeaders) {
  fs.readFile(file, (err, buf) => {
    if (err) return send(res, 404, 'Не найдено', { 'Content-Type': 'text/plain; charset=utf-8' });
    send(res, 200, buf, Object.assign({ 'Content-Length': buf.length, 'Content-Type': MIME_BY_EXT[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }, extraHeaders || {}));
  });
}
function page(res, name) { sendStatic(res, path.join(PUBLIC, name), { 'Cache-Control': 'no-store' }); }
const PRACTICE_PATH = '/static/ege-catalog/index.html';
const OGE_PRACTICE_PATH = '/static/oge-catalog/index.html';
function practicePage(res, exam = 'ege') {
  sendStatic(res, path.join(PUBLIC, 'practice-' + exam + '.html'), {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'self'; frame-ancestors 'self'; form-action 'none'",
  });
}

/* ---------- вход учителя ---------- */
const SESSION_DAYS = 180;
function isTeacher(req) {
  const t = cookies(req).sid;
  if (!t || t.length < 20) return false;
  const r = Q.sesGet.get(t);
  if (!r || r.created <= Date.now() - SESSION_DAYS * 864e5) return false;
  const config=loadConfig();
  return !!config.hash && r.auth_version === (config.sessionVersion || null);
}
const attempts = new Map();
function tooManyAttempts(ip) {
  const now = Date.now(), a = attempts.get(ip) || { n: 0, t: now };
  if (now - a.t > 15 * 60e3) { a.n = 0; a.t = now; }
  attempts.set(ip, a);
  return a.n >= 10;
}

/* ---------- файлы ---------- */
const INLINE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'application/pdf', 'text/plain', 'text/csv', 'text/markdown', 'audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg']);
const VARIANT_SOLUTION_OWNER = 'teacher:variant-solution';
function safeMime(m) {
  m = String(m || '').split(';')[0].trim().toLowerCase();
  if (INLINE_TYPES.has(m)) return m;
  if (/^image\/hei[cf]$/.test(m)) return m;
  return 'application/octet-stream';
}
function fileId() { return crypto.randomBytes(16).toString('hex'); }
function storeFile(buf, name, mime, id, owner) {
  id = id || fileId();
  const target=path.join(FILES_DIR,id);
  fs.writeFileSync(target,buf,{flag:'wx',mode:0o600});
  try { Q.fileAdd.run(id, String(name || 'файл').slice(0, 200), safeMime(mime), buf.length, Date.now(), owner || 'teacher'); }
  catch(e) { fs.unlinkSync(target); throw e; }
  return { id, url: '/_blob/' + id, contentType: safeMime(mime), sizeBytes: buf.length };
}
function dropFile(id) {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(String(id || ''))) return;
  Q.fileDel.run(id);
  try { fs.unlinkSync(path.join(FILES_DIR, id)); } catch (e) {}
}
function serveFile(req, res, id, download, displayName) {
  const f = Q.fileGet.get(id);
  if (!f) return send(res, 404, 'Файл не найден', { 'Content-Type': 'text/plain; charset=utf-8' });
  const p = path.join(FILES_DIR, id);
  fs.stat(p, (err, st) => {
    if (err) return send(res, 404, 'Файл не найден', { 'Content-Type': 'text/plain; charset=utf-8' });
    const inline = !download && INLINE_TYPES.has(f.mime);
    const extension = {'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/gif':'.gif','application/pdf':'.pdf'}[f.mime] || '';
    const filename = displayName ? displayName + extension : f.name;
    const headers = Object.assign({}, SEC_HEADERS, {
      'Content-Type': f.mime + (f.mime.startsWith('text/') ? '; charset=utf-8' : ''),
      'Content-Length': st.size,
      'Content-Disposition': (inline ? 'inline' : 'attachment') + "; filename*=UTF-8''" + encodeURIComponent(filename),
      'Cache-Control': 'private, no-store',
    });
    if (f.mime.startsWith('text/')) headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
    headers['Accept-Ranges'] = 'bytes';
    // Safari проигрывает аудио только с поддержкой Range-запросов
    const rm = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range || ''));
    if (rm && (rm[1] || rm[2])) {
      let a = rm[1] ? +rm[1] : st.size - +rm[2], b = rm[1] && rm[2] ? Math.min(+rm[2], st.size - 1) : st.size - 1;
      if (a < 0) a = 0;
      if (a > b || a >= st.size) { res.writeHead(416, Object.assign({}, SEC_HEADERS, { 'Content-Range': 'bytes */' + st.size })); return res.end(); }
      headers['Content-Range'] = 'bytes ' + a + '-' + b + '/' + st.size;
      headers['Content-Length'] = b - a + 1;
      res.writeHead(206, headers);
      if (req.method === 'HEAD') return res.end();
      return fs.createReadStream(p, { start: a, end: b }).on('error', () => res.destroy()).pipe(res);
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(p).on('error', () => res.destroy()).pipe(res);
  });
}

/* ---------- кабинет ученика ---------- */
function linkFor(sid) { const r = Q.linkBySid.get(sid); return r ? r.token : null; }
function ensureLink(sid, regen) {
  const cur = linkFor(sid);
  if (cur && !regen) return cur;
  const t = token(18);
  Q.linkPut.run(sid, t, Date.now());
  return t;
}
function metricsFor(lessons, sid) {
  let y = 0, n = 0, hs = 0, hn = 0, ok = 0, on = 0;
  for (const l of lessons) {
    const m = (l.marks || {})[sid] || {};
    if (m.att === 'y') y++; else if (m.att === 'n') n++;
    if (!l.noHw && (m.hw === 'done' || m.hw === 'part' || m.hw === 'none')) { hn++; hs += m.hw === 'done' ? 1 : m.hw === 'part' ? 0.5 : 0; }
    const cnt = parseInt(l.count, 10);
    if (!l.noHw && cnt > 0 && typeof m.ok === 'number') { ok += Math.min(m.ok, cnt + 2); on += cnt; }
  }
  return { att: (y + n) ? y / (y + n) * 100 : null, hw: hn ? hs / hn * 100 : null, ok: on ? ok / on * 100 : null };
}
/* ---------- варианты: проверка ответов ---------- */
function normAnswer(v) {
  return String(v == null ? '' : v).trim().toLowerCase()
    .replace(/\s+/g, '').replace(/,/g, '.').replace(/−|–|—/g, '-').replace(/^\+/, '').replace(/ё/g, 'е');
}
function sameAnswer(given, key) {
  const g = normAnswer(given);
  if (!g) return false;
  return String(key == null ? '' : key).split('|').some(k => {
    const n = normAnswer(k);
    if (!n) return false;
    if (g === n) return true;
    const a = Number(g), b = Number(n);
    return g !== '' && n !== '' && !isNaN(a) && !isNaN(b) && Math.abs(a - b) < 1e-9;
  });
}
function isShortFipiKey(key) {
  if (typeof key !== 'string' || !key.startsWith('fipi:')) return false;
  return practiceFipiIndex().byGuid.get(key.slice(5).toLowerCase())?.answer_type === 'Краткий ответ';
}
function ogeTask(key) {
  if (typeof key !== 'string' || !key.startsWith('oge:')) return null;
  return practiceOgeIndex().byGuid.get(key.slice(4).toLowerCase());
}
function exactDecimal(answer) {
  const value = answer.trim().replace(/−/g, '-').replace(',', '.');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(value)) return null;
  const [whole, fraction = ''] = value.replace(/^[+-]/, '').split('.');
  const integer = whole.replace(/^0+(?=\d)/, '');
  const tail = fraction.replace(/0+$/, '');
  const sign = value.startsWith('-') && (integer !== '0' || tail) ? '-' : '';
  return sign + integer + (tail ? '.' + tail : '');
}
function sameOgeAnswer(given, key, format) {
  const answer = given.trim();
  if (format === 'digits') return answer === key;
  if (format === 'choice_set') return [...answer].sort().join('') === [...key].sort().join('');
  const decimal = exactDecimal(answer);
  return decimal !== null && decimal === exactDecimal(key);
}
async function publicFipiPractice(req, res, exam = 'ege') {
  const isOge = exam === 'oge';
  const eligible = isOge ? key => Boolean(ogeTask(key)?.answer_format) : isShortFipiKey;
  if (req.method === 'GET') {
    const answers = getDoc('settings', PRACTICE_BANK)?.answers || {};
    return json(res, 200, {keys:Object.keys(answers).filter(eligible), solved:[]});
  }
  const {key, keys, answer, action} = (await readJson(req, 4096)) || {};
  const answers = getDoc('settings', PRACTICE_BANK)?.answers || {};
  if (action === 'print') return printPracticeAnswers(res, keys, answers, eligible);
  if (!eligible(key) || !Object.hasOwn(answers, key)) return json(res, 400, {error:'Задание недоступно.'});
  if (action === 'reveal') return json(res, 200, {answer:displayPracticeAnswer(answers[key])});
  if (typeof answer !== 'string' || !answer.trim() || answer.length > 120) {
    return json(res, 400, {error:'Проверьте задание и формат ответа.'});
  }
  const correct = isOge ? sameOgeAnswer(answer, answers[key], ogeTask(key).answer_format) : sameAnswer(answer, answers[key]);
  return json(res, 200, {correct, solved:correct});
}
function displayPracticeAnswer(key) {
  return String(key).split('|')[0].trim();
}
function printPracticeAnswers(res, keys, answers, allowed) {
  if (!Array.isArray(keys) || keys.length > 50 || !keys.every(key => typeof key === 'string')) {
    return json(res, 400, {error:'Некорректный список заданий.'});
  }
  const entries = keys.filter(key => Object.hasOwn(answers, key) && allowed(key))
    .map(key => [key, displayPracticeAnswer(answers[key])]);
  return json(res, 200, {answers:Object.fromEntries(entries)});
}
function canRevealPractice(record) {
  // Before the first correct answer every recorded attempt was an error.
  return Boolean(record && (record.revealedAt || (!record.solvedAt && record.attempts >= 3)));
}
function firstPracticeSuccess(record) {
  if (!record.solvedAt) return null;
  if (Object.hasOwn(record, 'firstSolvedAttempt')) return record.firstSolvedAttempt;
  // In older records only these cases uniquely identify the first correct attempt.
  if (record.attempts === 1 || (record.attempts === 2 && record.lastCorrect === false)) return 1;
  return null;
}
async function practiceProgress(req, res, tok, exam) {
  const body = req.method === 'POST' ? await readJson(req, 4096) : null;
  const link = Q.linkByTok.get(tok);
  if (!link) return json(res, 404, {error:'Ссылка не найдена.'});
  const sid = link.student_id;
  const groups = groupsForStudent(sid);
  if (!groups.length) return json(res, 404, {error:'Доступ к кабинету закрыт.'});
  const catalogs = catalogsForGroups(new Set(groups.map(group => group.id)));
  if (!practicePrograms(groups, catalogs).includes(exam)) return json(res, 403, {error:'Этот банк не подключён к кабинету.'});
  const isOge = exam === 'oge';
  const advanced = !isOge && usesAdvancedCollection(catalogs);
  const answers = getDoc('settings', PRACTICE_BANK)?.answers || {};
  const availableAdvanced = advanced ? new Set(advancedCollection().rows.map(task => 'advanced:' + task.id)) : new Set();
  const keys = Object.keys(answers).filter(isOge ? id => Boolean(ogeTask(id)?.answer_format) :
    id => id.startsWith('fipi:') || availableAdvanced.has(id));
  const progress = getDoc('practice', sid) || {};
  if (req.method === 'GET') {
    const revealable = keys.filter(id => canRevealPractice(progress[id]));
    return json(res, 200, {keys, solved:keys.filter(id => Boolean(progress[id]?.solvedAt)),
      ...(revealable.length ? {revealable} : {})});
  }
  if (body?.action === 'print') {
    return printPracticeAnswers(res, body.keys, answers, key =>
      keys.includes(key) && (progress[key]?.solvedAt || progress[key]?.revealedAt));
  }
  if (!keys.includes(body?.key)) return json(res, 400, {error:'Задание недоступно.'});
  const previous = progress[body.key] || {};
  if (body.action === 'reveal') {
    if (!canRevealPractice(previous)) return json(res, 403, {error:'Ответ откроется после трёх ошибок в этой задаче.'});
    if (!previous.revealedAt) {
      previous.revealedAt = Date.now();
      putDoc('practice', sid, progress);
    }
    return json(res, 200, {answer:displayPracticeAnswer(answers[body.key])});
  }
  if (typeof body.answer !== 'string' || !body.answer.trim() || body.answer.length > 120) {
    return json(res, 400, {error:'Проверьте задание и формат ответа.'});
  }
  const correct = isOge ? sameOgeAnswer(body.answer, answers[body.key], ogeTask(body.key).answer_format) : sameAnswer(body.answer, answers[body.key]);
  const solvedAt = previous.solvedAt || (correct ? Date.now() : null);
  const attempts = (previous.attempts || 0) + 1;
  const firstSolvedAttempt = !previous.solvedAt && correct ? attempts : firstPracticeSuccess(previous);
  progress[body.key] = {...previous, attempts, lastCorrect:correct, solvedAt, firstSolvedAttempt};
  putDoc('practice', sid, progress);
  return json(res, 200, {correct, solved:Boolean(solvedAt), canReveal:canRevealPractice(progress[body.key]), viewed:Boolean(previous.revealedAt)});
}
function practiceStats(sid, teacher = false) {
  const rows = new Map();
  let advancedTasks;
  for (const [key, record] of Object.entries(getDoc('practice', sid) || {})) {
    if (!record || !Number.isInteger(record.attempts) || record.attempts < 1) continue;
    const [source, id] = key.split(':');
    const showDescription = teacher || record.solvedAt || record.revealedAt;
    let number, description, code = id;
    if (source === 'fipi' || source === 'oge') {
      const task = source === 'fipi' ? practiceFipiIndex().byGuid.get(id.toLowerCase()) : ogeTask(key);
      number = task?.exam_number;
      code = task?.id ?? id;
      if (showDescription) description = task?.description;
    }
    else if (source === 'advanced') {
      // The archive importer validates this ID format. Old results survive archive replacement.
      const match = /^pif-(\d{2})-\d{3}-(?:a|dz)$/.exec(id);
      if (match) number = Number(match[1]);
      if (showDescription) {
        advancedTasks ??= new Map(advancedCollection().rows.map(t => [t.id, t.prototype_title]));
        description = advancedTasks.get(id);
      }
    } else continue;
    const position = Number.isInteger(number) && number > 0 ? number : null;
    const group = source + ':' + position;
    if (!rows.has(group)) rows.set(group, {source, number:position, tried:0, solved:0, attempts:0, tasks:[]});
    const row = rows.get(group);
    row.tried++;
    if (record.solvedAt) row.solved++;
    row.attempts += record.attempts;
    row.tasks.push({code, ...(description ? {description} : {}), firstSolvedAttempt:firstPracticeSuccess(record),
      solved:Boolean(record.solvedAt), viewed:Boolean(record.revealedAt)});
  }
  return [...rows.values()].sort((a,b) => (a.number ?? Infinity) - (b.number ?? Infinity));
}
function variantFor(vid, gids) {
  const v = ID_RE.test(vid) ? getDoc('variants', vid) : null;
  if (!v || !(v.groups || []).some(id => gids.has(id))) return null;
  return v;
}
function attemptsPublic(a, v) {
  const progress = variantProgress.summarize(a, v.part1 || []);
  if (!progress) return null;
  const last = a.attempts[a.attempts.length - 1];
  return {...progress, last:{at:last.at, answers:last.answers || {}, correct:last.correct || []}, revealed:a.revealed || {}};
}
// Сборник варианта: явное поле set или год из source («… ЕГЭпроф 2025» → «ЕГЭ 2025»)
function variantSet(v) {
  const set = String(v.set || '').trim(), src = String(v.source || '');
  if (set && !/^(?:ЕГЭ|ОГЭ) 20\d\d$/.test(set)) return set;          // своё название учителя
  const m = /(20\d\d)/.exec(set) || /(20\d\d)/.exec(src);
  if (!m) return set;
  if (variantProgress.variantExam(v) === 'oge') return 'ОГЭ ' + m[1];
  return (/ЕГЭ\s*проф/i.test(src) ? 'ЕГЭ профиль ' : 'ЕГЭ ') + m[1];
}
// Номера уникальны внутри экзамена и не зависят от доступа групп.
function validVariantNumber(value) {
  return typeof value === 'string' && /^\d{1,8}(?:\.\d{1,8})?$/.test(value);
}
function allocateVariantNumber(title, used) {
  const found = String(title || '').match(/(?:вариант\s*№?\s*|^\s*№?\s*)(\d{1,8})(?:\.(\d{1,8}))?/iu);
  if (found) {
    const base = String(Number(found[1]));
    const preferred = found[2] ? base + '.' + Number(found[2]) : base;
    if (!used.has(preferred)) return preferred;
    let suffix = 2;
    while (used.has(base + '.' + suffix)) suffix++;
    return base + '.' + suffix;
  }
  let number = 1;
  while (used.has(String(number))) number++;
  return String(number);
}
function setVariantNumber(id, variant, previous) {
  const exam = variantProgress.variantExam(variant);
  if (validVariantNumber(previous?.studentNumber) && previous.title === variant.title && variantProgress.variantExam(previous) === exam) {
    variant.studentNumber = previous.studentNumber;
    return;
  }
  const used = new Set(allDocs('variants').filter(d=>d.id!==id && variantProgress.variantExam(d.data)===exam).map(d=>d.data.studentNumber));
  variant.studentNumber = allocateVariantNumber(variant.title, used);
}
function initializeVariantNumbers() {
  const list = allDocs('variants').sort((a,b)=>(a.data.created||0)-(b.data.created||0) ||
    (a.data.order||0)-(b.data.order||0) || a.updated-b.updated || a.id.localeCompare(b.id));
  const used = {ege:new Set(), oge:new Set()}, missing = [];
  for (const doc of list) {
    const numbers = used[variantProgress.variantExam(doc.data)];
    if (validVariantNumber(doc.data.studentNumber) && !numbers.has(doc.data.studentNumber)) numbers.add(doc.data.studentNumber);
    else missing.push(doc);
  }
  for (const doc of missing) {
    const numbers = used[variantProgress.variantExam(doc.data)];
    doc.data.studentNumber = allocateVariantNumber(doc.data.title, numbers);
    numbers.add(doc.data.studentNumber);
    putDoc('variants', doc.id, doc.data);
  }
}
// Баллы за вторую часть ставит учитель вручную (коллекция vscores)
function part2Score(vid, sid) {
  const d = getDoc('vscores', (vid + '_' + sid).slice(0, 64));
  return d && d.studentId === sid && d.variantId === vid && typeof d.score === 'number' && isFinite(d.score) ? d.score : null;
}
// Шкалы перевода первичных баллов во вторичные (настраивает учитель)
function publicScales() {
  const d = getDoc('settings', 'scales') || {};
  const arr = a => Array.isArray(a) ? a.map(x => (typeof x === 'number' && isFinite(x)) ? x : null) : [];
  return { ege: arr(d.ege), oge: arr(d.oge), groups: isPlain(d.groups) ? d.groups : {} };
}
function publicVariant(id, v, sid, gids) {
  const strip = t => ({ n: String(t.n), files: (t.files || []).map(f=>({
    id:f.id, url:f.url, type:f.type, name:'Задание '+t.n,
  })) });
  return {
    id, title: 'Вариант ' + v.studentNumber, order: v.order || 0,
    exam: v.exam === 'oge' || v.exam === 'ege' ? v.exam : undefined,
    part1: (v.part1 || []).map(strip), part2: (v.part2 || []).map(strip),
    result: attemptsPublic(studentRecord('attempts',id,sid).data, v),
    p2: part2Score(id, sid),
    groups: gids ? (v.groups || []).filter(g => gids.has(g)) : [],
    sub: publicSub(studentRecord('submissions','var-'+id,sid).data),
  };
}

function studentRecord(coll,parent,sid) {
  const field=coll==='submissions'?'lessonId':'variantId';
  const legacy=(parent+'_'+sid).slice(0,64), existing=getDoc(coll,legacy);
  if(existing && existing[field]===parent && existing.studentId===sid) return {id:legacy,data:existing};
  const id=crypto.createHash('sha256').update(JSON.stringify([coll,parent,sid])).digest('hex');
  const extra=getDoc(coll,id);
  if(extra && extra[field]===parent && extra.studentId===sid) return {id,data:extra};
  return {id:existing?id:legacy,data:null};
}
function publicSub(d) {
  if (!d) return null;
  const fb = d.fb && d.fb.at ? { text: String(d.fb.text || ''), files: Array.isArray(d.fb.files) ? d.fb.files : [], audio: d.fb.audio || null, at: d.fb.at } : null;
  return { files: d.files || [], comment: d.comment || '', updated: d.updated || 0, seen: !!d.seenAt && d.seenAt >= (d.updated || 0), fb };
}
function isPaymentDate(value) {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}
function updateCabinetSettings(patch) {
  if (!isPlain(patch)) throw Object.assign(new Error('Нужны настройки кабинета.'), { status: 400 });
  const next = getDoc('settings', CABINET_SETTINGS) || {};
  function invalid(message) { throw Object.assign(new Error(message), { status: 400 }); }
  function announcement(value) {
    if (typeof value !== 'string' || value.length > 2000) invalid('Объявление должно быть не длиннее 2000 символов.');
    return value.trim();
  }
  if (Object.hasOwn(patch, 'announcement')) next.announcement = announcement(patch.announcement);
  for (const field of ['groupAnnouncements', 'paidUntil']) {
    if (!Object.hasOwn(patch, field)) continue;
    if (!isPlain(patch[field])) invalid('Не получилось прочитать настройки кабинета.');
    const entries = new Map(Object.entries(next[field] || {}));
    for (const [id, value] of Object.entries(patch[field])) {
      if (!ID_RE.test(id)) invalid('Неизвестная группа или ученик.');
      let text = value;
      if (field === 'groupAnnouncements') text = announcement(value);
      else if (value !== '' && !isPaymentDate(value)) invalid('Проверьте дату оплаты.');
      if (text) entries.set(id, text);
      else entries.delete(id);
    }
    next[field] = Object.fromEntries(entries);
  }
  putDoc('settings', CABINET_SETTINGS, next);
}
// ученик в архиве: данные хранятся, но доступ к кабинету закрыт
function isArchived(sid) {
  return allDocs('groups').some(g => (Array.isArray(g.data.archived) ? g.data.archived : []).some(s => s && s.id === sid));
}
function studentCtx(tok) {
  const row = Q.linkByTok.get(tok);
  if (!row) return null;
  const sid = row.student_id;
  const groups = allDocs('groups').filter(g => (g.data.students || []).some(s => s.id === sid));
  if (!groups.length) return null;
  return { sid, gids: new Set(groups.map(g => g.id)) };
}
/* ---------- уведомления учителю ---------- */
const MONTHS = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
function whoIs(sid, gid) {
  const groups = allDocs('groups');
  const g = groups.find(x => x.id === gid) || groups.find(x => (x.data.students || []).some(s => s.id === sid));
  const st = g && (g.data.students || []).find(s => s.id === sid);
  return (st ? st.name : 'Ученик') + (g && g.data.name ? ' (' + g.data.name + ')' : '');
}
function varLabel(v) { return 'Вариант ' + v.studentNumber + (variantSet(v) ? ' · ' + variantSet(v) : ''); }
function dateLabel(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d || ''));
  return m ? (+m[3]) + ' ' + MONTHS[+m[2] - 1] : '';
}
function photos(n) { return n + ' ' + (n % 10 === 1 && n % 100 !== 11 ? 'файл' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'файла' : 'файлов'); }

const STUDENT_PUSH = {
  materials: ['Добавлены материалы урока', 'В кабинете появились записи с доски или видео.'],
  homework: ['Добавлено домашнее задание', 'Откройте кабинет, чтобы посмотреть задание.'],
  feedback: ['Домашнее задание проверено', 'В кабинете есть ответ преподавателя.'],
};
function notifyStudent(sid, type, lid) {
  const tok = linkFor(sid);
  if (!tok || !studentCtx(tok)) return;
  const [title, body] = STUDENT_PUSH[type];
  push.notifySoon({
    title, body, url: '/s/' + tok + '/#l-' + encodeURIComponent(lid), tag: type + '-' + lid,
  }, { token: fileCredential(tok), type });
}
function addedAttachments(before, after) {
  const ids = new Set((Array.isArray(before) ? before : []).map(f => f?.id || f?.url).filter(Boolean));
  return Array.isArray(after) && after.some(f => (f?.id || f?.url) && !ids.has(f.id || f.url));
}
function notifyStudentDocument(coll, id, before, after) {
  if (coll === 'lessons') {
    const sameGroup = before?.groupId === after.groupId ? before : {};
    const materials = (!!after.video && after.video !== sameGroup.video) || addedAttachments(sameGroup.board, after.board);
    const homework = !after.noHw && ((!!after.hw && (sameGroup.noHw || after.hw !== sameGroup.hw)) ||
      addedAttachments(sameGroup.noHw ? [] : sameGroup.files, after.files));
    if (!materials && !homework) return;
    for (const student of getDoc('groups', after.groupId)?.students || []) {
      if (materials) notifyStudent(student.id, 'materials', id);
      if (homework) notifyStudent(student.id, 'homework', id);
    }
  }
  if (coll === 'submissions' && after.fb?.at && before?.fb?.at !== after.fb.at &&
      after.studentId && after.lessonId && groupsForStudent(after.studentId)
        .some(g => g.id === getDoc('lessons', after.lessonId)?.groupId)) {
    notifyStudent(after.studentId, 'feedback', after.lessonId);
  }
}

const STUDENT_TYPES = /^(image\/(jpeg|png|webp|gif|heic|heif)|application\/pdf)$/;
async function studentApi(req, res, tok, action) {
  const ctx = studentCtx(tok);
  if (!ctx) return json(res, 404, { error: 'Ссылка не найдена.' });
  const { sid } = ctx;
  if (action === 'upload') {
    if (Q.fileRecent.get(sid, Date.now() - 3600e3).n >= 60) return json(res, 429, { error: 'Слишком много файлов за час. Попробуйте позже.' });
    const mime = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!STUDENT_TYPES.test(mime)) return json(res, 400, { error: 'Можно отправлять только фото и PDF.' });
    const buf = await readBody(req, 20 * 1024 * 1024);
    if (!buf.length) return json(res, 400, { error: 'Пустой файл.' });
    let name = 'решение';
    try { name = decodeURIComponent(String(req.headers['x-filename'] || 'решение')); } catch {}
    const f = storeFile(buf, name, mime, null, sid);
    return json(res, 200, { id: f.id, url: f.url, name: name.slice(0, 200), type: f.contentType, size: f.sizeBytes });
  }
  const body = await readJson(req);
  if (action === 'push') {
    const binding = fileCredential(tok);
    if (body.events === undefined) return json(res, 200, { key: push.publicKey(), events: push.studentChoices(binding, body.endpoint) });
    const host = String(req.headers.host || 'localhost');
    const contact = /^(localhost|127\.|\[::1\])/.test(host) ? 'mailto:noreply@example.com' : 'https://' + host;
    const events = push.saveStudentChoices(binding, body.subscription, body.events, contact);
    return json(res, 200, { events });
  }
  if (action === 'check') {
    const vid = String(body.variantId || '');
    const v = variantFor(vid, ctx.gids);
    if (!v) return json(res, 404, { error: 'Вариант не найден.' });
    const record = studentRecord('attempts',vid,sid), aid = record.id;
    const doc = record.data || { variantId: vid, studentId: sid, attempts: [] };
    const clientId = String(body.clientId || '').slice(0, 64);
    let att = clientId && doc.attempts.find(x => x.clientId === clientId);
    if (!att) {
      const answers = {}, correct = [];
      (v.part1 || []).forEach(t => {
        const n = String(t.n), val = body.answers && body.answers[n];
        if (val == null || String(val).trim() === '') return;
        answers[n] = String(val).slice(0, 100);
        if (sameAnswer(val, t.answer)) correct.push(n);
      });
      if (!Object.keys(answers).length) return json(res, 400, { error: 'Впишите хотя бы один ответ.' });
      const before = doc.attempts.length ? attemptsPublic(doc, v) : null;
      att = { at: Date.now(), answers, correct, clientId };
      doc.attempts.push(att);
      if (doc.attempts.length > 200) doc.previousAttempts = variantProgress.append(doc.previousAttempts, doc.attempts.shift());
      doc.updated = att.at;
      putDoc('attempts', aid, doc);
      const now = attemptsPublic(doc, v);
      if (!before || now.best > before.best) {
        const gid = (v.groups || []).find(id => ctx.gids.has(id));
        push.notifySoon({
          title: 'Вариант: ' + whoIs(sid, gid),
          body: varLabel(v) + ' — ' + (before ? 'лучший результат ' + now.best + ' из ' + now.total + ', попыток: ' + now.count : 'верно ' + now.best + ' из ' + now.total + ' с первой попытки'),
          url: '/t/', tag: 'att-' + aid,
        });
      }
    }
    return json(res, 200, { correct: att.correct, answered: Object.keys(att.answers), result: attemptsPublic(doc, v) });
  }
  if (action === 'reveal') {
    const vid = String(body.variantId || ''), n = String(body.n || '');
    const v = variantFor(vid, ctx.gids);
    if (!v) return json(res, 404, { error: 'Вариант не найден.' });
    const t = (v.part1 || []).find(x => String(x.n) === n);
    const record = studentRecord('attempts',vid,sid), aid = record.id;
    const doc = record.data;
    const pub = doc && attemptsPublic(doc, v);
    if (!t || !pub || (pub.wrong[n] || 0) < 3) return json(res, 403, { error: 'Ответ откроется после трёх неверных попыток.' });
    const ans = String(t.answer || '').split('|')[0];
    doc.revealed = doc.revealed || {}; doc.revealed[n] = ans; doc.updated = Date.now();
    putDoc('attempts', aid, doc);
    return json(res, 200, { answer: ans, result: attemptsPublic(doc, v) });
  }
  const lessonId = String(body.lessonId || '');
  let lesson = null;
  if (lessonId.startsWith('var-')) {
    const v = variantFor(lessonId.slice(4), ctx.gids);
    if (v) lesson = { groupId: (v.groups || []).find(id => ctx.gids.has(id)), variant: true };
  } else if (ID_RE.test(lessonId)) lesson = getDoc('lessons', lessonId);
  if (!lesson || !ctx.gids.has(lesson.groupId)) return json(res, 404, { error: 'Занятие не найдено.' });
  const record = studentRecord('submissions',lessonId,sid), id=record.id;
  const cur = record.data || { lessonId, studentId: sid, groupId: lesson.groupId, files: [], comment: '', created: Date.now() };
  if (action === 'submit') {
    const add = [];
    for (const fid of Array.isArray(body.files) ? body.files.slice(0, 30) : []) {
      const f = typeof fid === 'string' && Q.fileGet.get(fid);
      if (!f || f.owner !== sid || cur.files.some(x => x.id === fid)) continue;
      add.push({ id: f.id, name: f.name, type: f.mime, size: f.size, url: '/_blob/' + f.id });
    }
    if (!add.length && typeof body.comment !== 'string') return json(res, 400, { error: 'Нечего отправлять.' });
    cur.files = cur.files.concat(add).slice(0, 40);
    if (typeof body.comment === 'string') cur.comment = body.comment.slice(0, 2000);
    cur.updated = Date.now();
    putDoc('submissions', id, cur);
    if (add.length) {
      const v = lesson.variant && getDoc('variants', lessonId.slice(4));
      push.notifySoon(v ? {
        title: 'Вторая часть: ' + whoIs(sid, lesson.groupId),
        body: varLabel(v) + ' · ' + photos(cur.files.length),
        url: '/t/', tag: 'sub-' + id,
      } : {
        title: 'Домашка: ' + whoIs(sid, lesson.groupId),
        body: 'К уроку ' + dateLabel(lesson.date) + (lesson.topic ? ' («' + String(lesson.topic).slice(0, 60) + '»)' : '') + ' · ' + photos(cur.files.length),
        url: '/t/', tag: 'sub-' + id,
      });
    }
    return json(res, 200, { sub: publicSub(cur) });
  }
  if (action === 'remove') {
    const fid = String(body.fileId || '');
    const f = Q.fileGet.get(fid);
    if (!f || f.owner !== sid || !cur.files.some(item=>item.id===fid)) return json(res, 404, { error: 'Файл не найден.' });
    cur.files = cur.files.filter(x => x.id !== fid);
    cur.updated = Date.now();
    if (cur.files.length || cur.comment) putDoc('submissions', id, cur); else Q.del.run('submissions', id);
    if (!allDocs('submissions').some(s=>(s.data.files||[]).some(item=>item.id===fid))) dropFile(fid);
    return json(res, 200, { sub: cur.files.length || cur.comment ? publicSub(cur) : null });
  }
  return json(res, 404, { error: 'Не найдено.' });
}
function groupsForStudent(sid) {
  return allDocs('groups').filter(g => (g.data.students || []).some(s => s.id === sid));
}
function catalogsForGroups(gids) {
  return allDocs('catalogs')
    .filter(c => (c.data.groups || []).some(id => gids.has(id)))
    .sort((a, b) => (a.data.order || 0) - (b.data.order || 0));
}
function namedPracticeProgram(name) {
  const label = String(name || '');
  if (/огэ|омикрон|omicron/i.test(label)) return 'oge';
  if (/егэ|альфа|бет+а|alpha|beta/i.test(label)) return 'ege';
  return null;
}
function practicePrograms(groups, catalogs) {
  const selected = new Set();
  const configured = getDoc('settings', 'scales')?.groups || {};
  for (const group of groups) {
    const assigned = catalogs.filter(catalog => (catalog.data.groups || []).includes(group.id))
      .map(catalog => catalog.data.exam || namedPracticeProgram(catalog.data.name))
      .filter(exam => exam === 'ege' || exam === 'oge');
    const fallback = configured[group.id] === 'ege' || configured[group.id] === 'oge' ?
      configured[group.id] : namedPracticeProgram(group.data.name);
    for (const exam of assigned.length ? assigned : [fallback]) if (exam) selected.add(exam);
  }
  return selected.has('oge') ? (selected.has('ege') ? ['ege', 'oge'] : ['oge']) : ['ege'];
}
function usesAdvancedCollection(catalogs) {
  return catalogs.some(c => c.data.advancedCollection === true);
}
const EMPTY_ADVANCED = {rows:[], readImage:() => null};
let bankCache = {id:null, collection:EMPTY_ADVANCED}, fipiIndex, ogeIndex;
function advancedCollection() {
  const id = getDoc('settings', PRACTICE_BANK)?.archiveId;
  if (typeof id !== 'string' || !/^[a-f0-9]{32}$/.test(id)) return EMPTY_ADVANCED;
  if (bankCache.id !== id) {
    try { bankCache = {id, collection:readAdvancedCollection(fs.readFileSync(path.join(FILES_DIR, id)))}; }
    catch { return EMPTY_ADVANCED; }
  }
  return bankCache.collection;
}
function practiceRows(prefix, student = false) {
  const positions = practiceFipiIndex().positions;
  return advancedCollection().rows.map(row => ({
    ...row,
    ...advancedInfo(row),
    prototype_title:student ? positions[row.exam_number] : row.prototype_title,
    images:row.images.map(({name, ...image}) => ({
      ...image, ...(student ? {alt:'Условие задания'} : {}), src:prefix + name,
    })),
  }));
}
function practiceBankSummary() {
  return {tasks:advancedCollection().rows.length, answers:Object.keys(getDoc('settings', PRACTICE_BANK)?.answers || {}).length};
}
function putPracticeArchive(bytes) {
  const collection = readAdvancedCollection(bytes);
  const current = getDoc('settings', PRACTICE_BANK) || {};
  const archive = storeFile(bytes, 'HelenMath-advanced.zip', 'application/zip');
  try { putDoc('settings', PRACTICE_BANK, {...current, archiveId:archive.id}); }
  catch (error) { dropFile(archive.id); throw error; }
  bankCache = {id:archive.id, collection};
  if (current.archiveId && Q.fileGet.get(current.archiveId)?.name === 'HelenMath-advanced.zip') dropFile(current.archiveId);
  return practiceBankSummary();
}
function practiceFipiIndex() {
  if (!fipiIndex) {
    const js = fs.readFileSync(path.join(__dirname, 'fipi-catalog-source.js'), 'utf8');
    const data = JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1));
    const publicTypes = Object.fromEntries(Object.entries(data.prototypes).map(([id, type]) =>
      [id, {...type, title:egeTheme(id, type.exam_number, data.exam_positions[type.exam_number])}]));
    fipiIndex = {
      project:data.project,
      positions:data.exam_positions,
      publicScript:Buffer.from('window.HelenMathFipiData=' + JSON.stringify({...data, prototypes:publicTypes}) + ';'),
      byCode:new Map(data.tasks.map(row => [row.id.toUpperCase(), 'fipi:' + row.guid])),
      byGuid:new Map(data.tasks.map(row => [row.guid.toLowerCase(), {
        id:row.id, guid:row.guid, exam_number:row.exam_number, answer_type:row.answer_type,
        description:data.prototypes[row.prototype_id]?.title,
      }])),
    };
  }
  return fipiIndex;
}
const OGE_PROJECT = 'DE0E276E497AB3784C3FC4CC20248DC0';
function practiceOgeIndex() {
  if (!ogeIndex) {
    const js = fs.readFileSync(path.join(PUBLIC, 'static/oge-catalog/catalog-data.js'), 'utf8');
    const data = JSON.parse(js.slice(js.indexOf('{'), js.lastIndexOf('}') + 1));
    const scenarios = new Map(data.scenarios.map(s => [s.guid, s.topic]));
    ogeIndex = {
      project:data.project,
      byGuid:new Map(data.tasks.map(row => [row.guid.toLowerCase(), {
        guid:row.guid, id:row.id, answer_format:row.answer_format, exam_number:row.exam_number,
        description:[scenarios.get(row.scenario_guid), ...row.topic_codes.map(code => data.topics[code])].filter(Boolean).join(' · '),
      }])),
    };
  }
  return ogeIndex;
}
function parseFipiAnswers(data, index, isOge) {
  if (!isPlain(data) || !Array.isArray(data.answers)) throw invalid('В JSON нужен список answers.');
  if (data.project != null && data.project !== index.project) throw invalid('Этот файл относится к другому банку ФИПИ.');
  if (data.count != null && data.count !== data.answers.length) throw invalid('Число записей в JSON не совпадает с count.');
  const pending = Object.create(null);
  for (const [i, record] of data.answers.entries()) {
    const guid = typeof record?.guid === 'string' ? record.guid.trim().toLowerCase() : '';
    const row = index.byGuid.get(guid);
    if (!row) throw invalid('Запись ' + (i + 1) + ': guid не найден в каталоге ФИПИ.');
    if (isOge ? !row.answer_format : row.answer_type !== 'Краткий ответ') throw invalid('Запись ' + (i + 1) + ': задача ' + row.id + ' требует развёрнутого ответа.');
    const answer = typeof record.answer === 'string' || Number.isFinite(record.answer) ? String(record.answer).trim() : '';
    if (!answer || answer.length > 150) throw invalid('Запись ' + (i + 1) + ': проверьте ответ.');
    if (isOge && (row.answer_format === 'number' ? exactDecimal(answer) === null :
      !/^\d+$/.test(answer) || (row.answer_format === 'choice_set' && new Set(answer).size !== answer.length))) {
      throw invalid('Запись ' + (i + 1) + ': формат ответа не соответствует карточке ' + row.id + '.');
    }
    const key = (isOge ? 'oge:' : 'fipi:') + row.guid;
    if (Object.hasOwn(pending, key)) throw invalid('Запись ' + (i + 1) + ': повторяющийся guid.');
    pending[key] = answer;
  }
  if (!Object.keys(pending).length) throw invalid('В JSON нет ответов для загрузки.');
  return pending;
}
function parseTextAnswers(text, fipiCodes) {
  const advanced = new Map(advancedCollection().rows.map(row => [row.id.toUpperCase(), 'advanced:' + row.id]));
  const pending = Object.create(null);
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim() || /^\s*(?:код|code)\s*;/i.test(line)) continue;
    const separator = line.indexOf(';');
    const code = line.slice(0, separator).trim().toUpperCase();
    const answer = line.slice(separator + 1).trim();
    const key = fipiCodes.get(code) || advanced.get(code);
    if (separator < 1 || !key || !answer || answer.length > 150) throw invalid('Строка ' + (index + 1) + ': проверьте код задачи и ответ.');
    if (Object.hasOwn(pending, key) && pending[key] !== answer) throw invalid('Строка ' + (index + 1) + ': для этого кода уже указан другой ответ.');
    pending[key] = answer;
  }
  if (!Object.keys(pending).length) throw invalid('Добавьте строки в формате код;ответ.');
  return pending;
}
function putPracticeAnswers(text) {
  const source = text.replace(/^\uFEFF/, '').trim();
  let pending;
  if (source.startsWith('{')) {
    let data;
    try { data = JSON.parse(source); }
    catch { throw invalid('Файл с ответами не удалось прочитать как JSON.'); }
    const isOge = data?.project === OGE_PROJECT;
    pending = parseFipiAnswers(data, isOge ? practiceOgeIndex() : practiceFipiIndex(), isOge);
  } else pending = parseTextAnswers(source, practiceFipiIndex().byCode);
  const current = getDoc('settings', PRACTICE_BANK) || {};
  putDoc('settings', PRACTICE_BANK, {...current, answers:{...current.answers, ...pending}});
  return practiceBankSummary();
}
function studentPayload(tok) {
  const row = Q.linkByTok.get(tok);
  if (!row) return null;
  const sid = row.student_id;
  const groups = groupsForStudent(sid);
  if (!groups.length) return null;
  const me = groups[0].data.students.find(s => s.id === sid);
  const cabinet = getDoc('settings', CABINET_SETTINGS) || {};
  const paymentDate = (cabinet.paidUntil || {})[sid];
  const announcements = [];
  if (typeof cabinet.announcement === 'string' && cabinet.announcement.trim()) {
    announcements.push({ text: cabinet.announcement });
  }
  for (const group of groups) {
    const message = (cabinet.groupAnnouncements || {})[group.id];
    if (typeof message === 'string' && message.trim()) announcements.push({ group: group.data.name, text: message });
  }
  const gids = new Set(groups.map(g => g.id));
  const catalogs = catalogsForGroups(gids);
  const raw = allDocs('lessons').map(l => Object.assign({ id: l.id }, l.data)).filter(l => gids.has(l.groupId));
  // среднее по группе: среднее из процентов всех учеников этих групп
  const mates = new Set();
  groups.forEach(g => (g.data.students || []).forEach(s => mates.add(s.id)));
  function avgOf(ls) {
    const out = {};
    ['att', 'hw', 'ok'].forEach(k => {
      const vals = [...mates].map(id => metricsFor(ls, id)[k]).filter(v => v != null);
      out[k] = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
    });
    return out;
  }
  const avg = avgOf(raw);
  // среднее по группе за каждый месяц, чтобы ученик мог смотреть статистику по месяцам
  const avgByMonth = {};
  [...new Set(raw.map(l => String(l.date || '').slice(0, 7)).filter(m => /^\d{4}-\d{2}$/.test(m)))]
    .forEach(m => { avgByMonth[m] = avgOf(raw.filter(l => String(l.date).slice(0, 7) === m)); });
  const lessons = raw.map(l => ({
    id: l.id, groupId: l.groupId, date: l.date, topic: l.topic || '',
    noHw: !!l.noHw, hw: l.noHw ? '' : (l.hw || ''), count: parseInt(l.count, 10) || null,
    labels: Array.isArray(l.labels) ? l.labels : null,
    video: l.video || '', files: l.noHw ? [] : (l.files || []), board: l.board || [],
    mark: (l.marks || {})[sid] || {},
    sub: publicSub(studentRecord('submissions',l.id,sid).data),
  }));
  return {
    student: { id: sid, name: me.name, paidUntil: isPaymentDate(paymentDate) ? paymentDate : null },
    announcements,
    groups: groups.map(g => ({ id: g.id, name: g.data.name })),
    practicePrograms: practicePrograms(groups, catalogs),
    interactives: interactives.student({ sid, gids }),
    variants: allDocs('variants')
      .filter(v => (v.data.groups || []).some(id => gids.has(id)))
      .map(v => publicVariant(v.id, v.data, sid, gids))
      .sort((a, b) => a.title.localeCompare(b.title, 'ru', { numeric: true }) || a.order - b.order),
    catalogs: catalogs.map(c => ({ id: c.id, name: c.data.name || 'Задания', tasks: (c.data.tasks || []).map(t => ({
      n: String(t.n || ''), title: t.title || '', materials: t.materials || [], practice: t.practice || [], full: Array.isArray(t.full) ? t.full : [] })) })),
    lessons, groupAvg: avg, groupAvgByMonth: avgByMonth, scales: publicScales(),
  };
}

// A file URL contains no credential. The browser receives a separate, path-scoped
// cookie for each cabinet, so siblings can use the same device in different tabs.
function fileCredential(tok) {
  return crypto.createHash('sha256').update('journal-files:' + tok).digest('hex');
}
function visibleFiles(payload) {
  const ids = new Map();
  function add(files, variantConditions) {
    for (const f of files || []) if (f && f.kind !== 'link') {
      const id = f.id || /^\/_blob\/([\w-]+)$/.exec(f.url || '')?.[1];
      if (id && (variantConditions || !ids.has(id))) ids.set(id, variantConditions ? f.name : null);
    }
  }
  function submission(s) {
    if (!s) return;
    add(s.files);
    if (s.fb) { add(s.fb.files); add([s.fb.audio]); }
  }
  if (!payload) return ids;
  for (const l of payload.lessons) { add(l.files); add(l.board); submission(l.sub); }
  for (const v of payload.variants) {
    for (const task of [...v.part1, ...v.part2]) add(task.files, true);
    submission(v.sub);
  }
  for (const c of payload.catalogs) for (const t of c.tasks) { add(t.materials); add(t.full); }
  return ids;
}
const fileGrants = new Map();
const changeCount = db.prepare('SELECT total_changes() AS n');
let grantVersion = -1;
function studentFileToken(req, sid) {
  const current = linkFor(sid), proof = cookies(req).journal_files || '';
  if (!current || !/^[0-9a-f]{64}$/.test(proof) ||
      !crypto.timingSafeEqual(Buffer.from(proof), Buffer.from(fileCredential(current)))) return null;
  return current;
}
function studentFileGrant(req, sid, fid) {
  const current = studentFileToken(req, sid);
  if (!current) return false;
  if (Q.fileGet.get(fid)?.owner === VARIANT_SOLUTION_OWNER) return false;
  const version = changeCount.get().n;
  if (version !== grantVersion) { fileGrants.clear(); grantVersion = version; }
  if (!fileGrants.has(sid)) {
    if (fileGrants.size >= 256) fileGrants.delete(fileGrants.keys().next().value);
    fileGrants.set(sid, visibleFiles(studentPayload(current)));
  }
  const files = fileGrants.get(sid);
  return files.has(fid) ? {displayName:files.get(fid)} : null;
}

/* ---------- импорт архива из журнала на Claude ---------- */
function importArchive(buf, confirmation) {
  const zip=readZip(buf);
  let data;
  try { data=JSON.parse(zip.read('data.json').toString('utf8')); }
  catch { throw invalid('Не удалось прочитать data.json.'); }
  if(!isPlain(data) || !isPlain(data.files)) throw invalid('В архиве отсутствует список файлов.');
  for(const coll of ['groups','lessons']) {
    if(!Array.isArray(data[coll])) throw invalid('В архиве отсутствует раздел '+coll+'.');
    const seen=new Set();
    for(const doc of data[coll]) {
      if(!doc || typeof doc.id!=='string' || !ID_RE.test(doc.id) || seen.has(doc.id) || !isPlain(doc.data))
        throw invalid('Некорректная запись в разделе '+coll+'.');
      seen.add(doc.id);
    }
  }
  const groups=new Set(data.groups.map(g=>g.id));
  for (const {data:g} of data.groups) for (const roster of [g.students,g.archived]) {
    if (roster!=null && (!Array.isArray(roster) || roster.some(s=>!s || typeof s.id!=='string' || !ID_RE.test(s.id))))
      throw invalid('Некорректный список учеников.');
  }
  for(const {data:l} of data.lessons) {
    if(!groups.has(l.groupId)) throw invalid('У занятия отсутствует группа.');
    for(const entries of [l.files,l.board]) {
      if(entries==null) continue;
      if(!Array.isArray(entries) || entries.some(f=>!f || !Object.hasOwn(data.files,f.id))) throw invalid('В архиве отсутствует вложение занятия.');
    }
  }
  const entries=Object.entries(data.files);
  for(const [id,meta] of entries) {
    if(!/^[\w-]{6,64}$/.test(id) || !isPlain(meta) || !zip.read('files/'+id)) throw invalid('Не удалось проверить вложение.');
  }
  const before={groups:allDocs('groups'),lessons:allDocs('lessons')};
  const receipt=crypto.createHash('sha256').update(buf).update(JSON.stringify(before)).digest('hex');
  const summary={groups:data.groups.length,lessons:data.lessons.length,files:entries.length,
    previousGroups:before.groups.length,previousLessons:before.lessons.length};
  if(confirmation===null) return {...summary,receipt};
  if(confirmation!==receipt) throw Object.assign(new Error('Архив или журнал изменился. Проверьте архив ещё раз.'),{status:409});
  createBackup(DATA_DIR,'preimport');
  const created=[], ids=new Map();
  db.exec('BEGIN IMMEDIATE');
  try {
    for(const [id,meta] of entries) {
      const bytes=zip.read('files/'+id), old=Q.fileGet.get(id), source=path.join(FILES_DIR,id);
      if(old && old.owner==='teacher' && old.name===meta.name && old.mime===safeMime(meta.type) &&
          old.size===bytes.length && fs.existsSync(source) && fs.readFileSync(source).equals(bytes)){
        ids.set(id,id); continue;
      }
      const f=storeFile(bytes,meta.name,meta.type,(old||fs.existsSync(source))?fileId():id);
      created.push(f.id); ids.set(id,f.id);
    }
    for(const {data:l} of data.lessons) for(const f of [...(l.files||[]),...(l.board||[])]) {
      f.id=ids.get(f.id); f.url='/_blob/'+f.id;
    }
    for(const coll of ['groups','lessons']) {
      Q.delColl.run(coll);
      for(const doc of data[coll]) putDoc(coll,doc.id,doc.data);
    }
    db.exec('COMMIT');
  } catch(e) {
    db.exec('ROLLBACK');
    for(const id of created) fs.rmSync(path.join(FILES_DIR,id),{force:true});
    throw e;
  }
  return summary;
}

/* ---------- загрузка вариантов из архива ---------- */
// В архиве одна или несколько папок, в каждой variant.json и картинки заданий:
// {"title":"Вариант 1","part1":[{"n":"1","images":["01.png"],"answer":"12"}],"part2":[{"n":"13","images":["13.png"]}]}
// solutionPdf — необязательный PDF с ключом для преподавателя, отдельно от картинок условий.
function storeVariantSolution(bytes, name) {
  if (!bytes || bytes.length > 25 * 1024 * 1024 || !bytes.subarray(0, 1024).includes(Buffer.from('%PDF-')))
    throw invalid('Выберите PDF с ответами и решениями объёмом до 25 МБ.');
  name = String(name || 'Ответы и решения.pdf').slice(0,200);
  const file = storeFile(bytes, name, 'application/pdf', undefined, VARIANT_SOLUTION_OWNER);
  return { id:file.id, url:file.url, name, type:'application/pdf' };
}
function variantFileIds(v) {
  const tasks = [...(v?.part1 || []), ...(v?.part2 || [])];
  return [...tasks.flatMap(t => (t.files || []).map(f => f.id)), v?.solutionPdf?.id];
}
function detachUnreferencedFiles(ids) {
  const removed = [];
  const referenced = db.prepare('SELECT 1 FROM docs WHERE instr(data, ?) > 0 LIMIT 1');
  for (const id of new Set(ids)) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{6,64}$/.test(id) || referenced.get(id)) continue;
    Q.fileDel.run(id);
    removed.push(id);
  }
  return removed;
}
function unlinkVariantFiles(ids) {
  for (const id of ids) {
    try { fs.rmSync(path.join(FILES_DIR, id), {force:true}); } catch (e) {}
  }
}
function importVariants(buf, exam) {
  const z = readZip(buf);
  const metas = z.names.filter(n => /(^|\/)variant\.json$/.test(n));
  if (!metas.length) throw Object.assign(new Error('В архиве нет variant.json.'), { status: 400 });
  const out = [], created = [], replaced = [];
  const existing = allDocs('variants').filter(d => variantProgress.variantExam(d.data) === exam).length;
  let removed = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [k, mp] of metas.entries()) {
      const dir = mp.slice(0, mp.length - 'variant.json'.length);
      const spec = JSON.parse(z.read(mp).toString('utf8'));
      const conv = (t) => ({
        n: String(t.n), answer: t.answer == null ? undefined : String(t.answer),
        files: (t.images || []).map(img => {
          const b = z.read(dir + img);
          if (!b) throw invalid('Нет файла ' + dir + img);
          const mime = /\.png$/i.test(img) ? 'image/png' : /\.webp$/i.test(img) ? 'image/webp' : 'image/jpeg';
          const f = storeFile(b, img, mime);
          created.push(f.id);
          return { id: f.id, url: f.url, type: mime, name: img };
        }),
      });
      const title = String(spec.title || ('Вариант ' + (existing + k + 1)));
      const set = variantSet({ exam, set: spec.set, source: spec.source });
      const part1 = (spec.part1 || []).map(conv), part2 = (spec.part2 || []).map(conv);
      let solutionPdf;
      if (spec.solutionPdf != null && typeof spec.solutionPdf !== 'string') throw invalid('Неверное имя PDF с решениями.');
      if (spec.solutionPdf) {
        solutionPdf = storeVariantSolution(z.read(dir + spec.solutionPdf), spec.solutionPdf.split('/').pop());
        created.push(solutionPdf.id);
      }
      // Повторная загрузка сохраняет назначение групп и исправленные учителем ответы.
      const old = allDocs('variants').find(d => variantProgress.variantExam(d.data) === exam && d.data.title === title && variantSet(d.data) === set);
      if (old) {
        for (const [tasks, previous] of [[part1, old.data.part1], [part2, old.data.part2]]) {
          const answers = new Map((previous || []).map(t=>[String(t.n), t.answer]));
          tasks.forEach(t => { if (answers.get(t.n)) t.answer = answers.get(t.n); });
        }
        replaced.push(...variantFileIds(old.data));
        const doc = Object.assign({}, old.data, { exam, set, source: String(spec.source || old.data.source || ''), part1, part2, updated: Date.now() });
        if (solutionPdf) doc.solutionPdf = solutionPdf;
        putDoc('variants', old.id, doc);
        out.push({ id: old.id, title, part1: part1.length, part2: part2.length, updated: true });
        continue;
      }
      const id = crypto.randomBytes(10).toString('hex');
      const doc = { title, exam, set, order: existing + k, groups: [],
        source: String(spec.source || ''), part1, part2, created: Date.now() };
      if (solutionPdf) doc.solutionPdf = solutionPdf;
      setVariantNumber(id, doc);
      putDoc('variants', id, doc);
      out.push({ id, title: doc.title, part1: part1.length, part2: part2.length });
    }
    removed = detachUnreferencedFiles(replaced);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    unlinkVariantFiles(created);
    throw e;
  }
  unlinkVariantFiles(removed);
  return { variants: out };
}

function putVariantSolution(id, bytes, name) {
  const variant = getDoc('variants', id);
  if (!variant) throw Object.assign(new Error('Вариант не найден.'), {status:404});
  let file, removed = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    file = storeVariantSolution(bytes, name);
    putDoc('variants', id, {...variant, solutionPdf:file, updated:Date.now()});
    removed = detachUnreferencedFiles([variant.solutionPdf?.id]);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    if (file) unlinkVariantFiles([file.id]);
    throw e;
  }
  unlinkVariantFiles(removed);
  return file;
}

function deleteVariant(id) {
  let removedFiles = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    const variant = getDoc('variants', id);
    const files = variantFileIds(variant);
    Q.del.run('variants', id);
    for (const coll of ['attempts', 'vscores']) {
      for (const doc of allDocs(coll)) {
        if (doc.data.variantId === id) Q.del.run(coll, doc.id);
      }
    }
    removedFiles = detachUnreferencedFiles(files);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  unlinkVariantFiles(removedFiles);
}

/* ---------- маршруты ---------- */
// Only the last public preview request per service and resource, in memory.
const previews = {Telegram:{}, Meta:{}, VK:{}};
function previewService(req) {
  const ua = req.headers['user-agent'] || '';
  if (/TelegramBot/i.test(ua)) return 'Telegram';
  if (/facebookexternalhit|meta-external|Facebot|ThreadsBot/i.test(ua)) return 'Meta';
  if (/vkShare|vkBot/i.test(ua)) return 'VK';
}
async function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname, m = req.method;
  const cover = p === '/static/helenmath/card.jpg';
  const preview = (cover || p === '/' || p === '/math') && previewService(req);
  if (preview && m === 'GET') {
    const key = cover ? 'image' : p;
    const entry = previews[preview][key] = {at:new Date().toISOString(), status:'pending'};
    res.once('finish', () => { entry.status = res.statusCode; });
    res.once('close', () => { if (!res.writableFinished) entry.status = 'interrupted'; });
  }
  let mm;
  const ip = req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress;

  if (p === '/healthz') {
    db.prepare('SELECT id FROM docs LIMIT 1').get();
    return send(res, 200, 'ok', { 'Content-Type': 'text/plain', 'Cache-Control':'no-store' });
  }
  if (p === PRACTICE_PATH && (m === 'GET' || m === 'HEAD')) return practicePage(res);
  if (p === OGE_PRACTICE_PATH && (m === 'GET' || m === 'HEAD')) return practicePage(res, 'oge');
  if (p === '/static/ege-catalog/fipi-data.js' && (m === 'GET' || m === 'HEAD')) {
    return send(res, 200, practiceFipiIndex().publicScript, {'Content-Type':MIME_BY_EXT['.js'], 'Cache-Control':'no-cache'});
  }
  if (p === '/api/fipi-practice' && (m === 'GET' || m === 'POST')) return publicFipiPractice(req, res);
  if (p === '/api/oge-practice' && (m === 'GET' || m === 'POST')) return publicFipiPractice(req, res, 'oge');
  if (p.startsWith('/static/') && (m === 'GET' || m === 'HEAD')) {
    const f = path.normalize(path.join(PUBLIC, p));
    if (!f.startsWith(path.join(PUBLIC, 'static'))) return send(res, 404, '');
    if (cover) return sendStatic(res, f, {'Cache-Control':'public, max-age=86400'});
    return sendStatic(res, f);
  }
  if (p === '/sw.js' && m === 'GET') return sendStatic(res, path.join(PUBLIC, 'sw.js'), { 'Service-Worker-Allowed': '/', 'Cache-Control': 'no-cache' });
  if (p === '/manifest.webmanifest' && m === 'GET') return sendStatic(res, path.join(PUBLIC, 'manifest.webmanifest'));
  if (p === '/robots.txt' && (m === 'GET' || m === 'HEAD')) {
    return send(res, 200, 'User-agent: *\nAllow: /\nDisallow: /t/\nDisallow: /s/\nDisallow: /api/\nDisallow: /student-files/\nDisallow: /_blob/\n', {'Content-Type':'text/plain; charset=utf-8'});
  }
  if ((p === '/' || p === '/math') && (m === 'GET' || m === 'HEAD')) {
    let html = landingContent.render(landingOverrides());
    if (p === '/math') html = html.replace('property="og:url" content="https://helenmath.ru/"', 'property="og:url" content="https://helenmath.ru/math"');
    if (preview) {
      html = html.split('<link rel="icon"')[0] + '</head><body><h1>Математика с Еленой Усковой</h1><p>Подготовка к ОГЭ и профильному ЕГЭ.</p></body></html>';
    }
    return send(res, 200, html, {'Content-Type':'text/html; charset=utf-8', 'Content-Length':Buffer.byteLength(html), 'Vary':'User-Agent', 'Cache-Control':'public, max-age=0, must-revalidate'});
  }
  if (p === '/login' && m === 'GET') return isTeacher(req) ? redirect(res, '/t/') : page(res, 'login.html');
  if (p === '/login' && m === 'POST') {
    if (tooManyAttempts(ip)) return json(res, 429, { error: 'Слишком много попыток. Подождите 15 минут.' });
    const body = await readJson(req);
    const config=loadConfig();
    if (!checkPassword(body.password,config)) {
      attempts.get(ip).n++;
      return json(res, 401, { error: 'Неверный пароль.' });
    }
    if(config.totp) {
      if(!body.code) return json(res,401,{needsCode:true,error:'Введите код из приложения-аутентификатора.'});
      const step=totp.matchingStep(config.totp,body.code);
      if(step===null || !db.prepare('INSERT INTO totp_steps(version,step) VALUES(?,?) ON CONFLICT(version) DO UPDATE SET step=excluded.step WHERE excluded.step>totp_steps.step').run(config.sessionVersion,step).changes){
        attempts.get(ip).n++;
        return json(res,401,{needsCode:true,error:'Нужен новый действующий код.'});
      }
    }
    const t = token(32);
    Q.sesAdd.run(t, Date.now(),config.sessionVersion||null);
    Q.sesOld.run(Date.now() - SESSION_DAYS * 864e5);
    res.setHeader('Set-Cookie', `sid=${t}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
    return json(res, 200, { ok: true });
  }
  if (p === '/logout' && m === 'POST') {
    const t = cookies(req).sid; if (t) Q.sesDel.run(t);
    res.setHeader('Set-Cookie', 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
    return json(res, 200, { ok: true });
  }
  if ((p === '/t' || p === '/t/') && m === 'GET') return isTeacher(req) ? page(res, 'teacher.html') : redirect(res, '/login');
  if (p === '/t/site' && m === 'GET') {
    if (!isTeacher(req)) return redirect(res, '/login');
    return send(res, 200, landingContent.render(landingOverrides(), true), {
      'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store', 'X-Robots-Tag':'noindex',
    });
  }
  if (p === '/t/interactives' && m === 'GET') return isTeacher(req) ? page(res, 'interactives.html') : redirect(res, '/login');
  if (p === '/t/practice' && m === 'GET') return isTeacher(req) ?
    practicePage(res, url.searchParams.get('exam') === 'oge' ? 'oge' : 'ege') : redirect(res, '/login');
  if ((mm = /^\/t\/practice-media\/(\d{2}-\d{3}-(?:a|dz)\.webp)$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
    const image = isTeacher(req) && advancedCollection().readImage(mm[1]);
    if (!image) return send(res, 404, '', {'Cache-Control':'no-store'});
    return send(res, 200, image, {'Content-Type':'image/webp', 'Cache-Control':'private, no-store'});
  }

  if ((mm = /^\/s\/([A-Za-z0-9_-]{10,64})\/tree\/([\w-]{1,64})$/.exec(p)) && m === 'GET') {
    const ctx = studentCtx(mm[1]);
    return ctx && interactives.student(ctx).some(version => version.id === mm[2]) ? page(res, 'tree.html') : page(res, 'notfound.html');
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})\/tree\/([\w-]{1,64})$/.exec(p)) && m === 'POST') {
    if (!String(req.headers['x-journal'] || '')) return json(res, 403, {error:'Запрос отклонён.'});
    const body = await readJson(req, 32768);
    const game = interactives.game(studentCtx(mm[1]), mm[2], body);
    return game ? json(res, 200, game) : json(res, 404, {error:'Этот интерактив сейчас недоступен.'});
  }
  if ((mm = /^\/s\/([A-Za-z0-9_-]{10,64})\/(sw\.js|manifest\.webmanifest)$/.exec(p)) && m === 'GET') {
    if (!studentCtx(mm[1])) return send(res, 404, '', { 'Cache-Control': 'no-store' });
    if (mm[2] === 'sw.js') return sendStatic(res, path.join(PUBLIC, 'sw.js'), { 'Cache-Control': 'no-cache' });
    const scope = '/s/' + mm[1] + '/';
    return send(res, 200, JSON.stringify({
      name: 'HelenMath · Кабинет ученика', short_name: 'HelenMath', lang: 'ru',
      id: scope, start_url: scope, scope, display: 'standalone',
      background_color: '#f8f4fc', theme_color: '#703b94',
      icons: [192, 512].map(size => ({ src: '/static/icon-' + size + '.png', sizes: size + 'x' + size, type: 'image/png' })),
    }), { 'Content-Type': 'application/manifest+json', 'Cache-Control': 'no-store' });
  }
  if ((mm = /^\/s\/([A-Za-z0-9_-]{10,64})(\/practice)?\/?$/.exec(p)) && m === 'GET') {
    const row = Q.linkByTok.get(mm[1]);
    if (!row) return page(res, 'notfound.html');
    let exam;
    if (mm[2]) {
      const groups = groupsForStudent(row.student_id);
      if (!groups.length) return page(res, 'notfound.html');
      const programs = practicePrograms(groups, catalogsForGroups(new Set(groups.map(group => group.id))));
      exam = programs.includes(url.searchParams.get('exam')) ? url.searchParams.get('exam') : programs[0];
    }
    res.setHeader('Set-Cookie', 'journal_files=' + fileCredential(mm[1]) + '; Path=/student-files/' +
      row.student_id + '/; HttpOnly; SameSite=Lax' + (isHttps(req) ? '; Secure' : ''));
    return mm[2] ? practicePage(res, exam) : page(res, 'student.html');
  }
  if ((mm = /^\/student-files\/([\w-]{1,64})\/advanced\/(\d{2}-\d{3}-(?:a|dz)\.webp)$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
    const sid = mm[1];
    if (studentFileToken(req, sid)) {
      const gids = new Set(groupsForStudent(sid).map(g => g.id));
      if (usesAdvancedCollection(catalogsForGroups(gids))) {
        const image = advancedCollection().readImage(mm[2]);
        if (image) return send(res, 200, image, {'Content-Type':'image/webp', 'Cache-Control':'private, no-store'});
      }
    }
    return send(res, 404, '', {'Cache-Control': 'no-store'});
  }
  if ((mm = /^\/student-files\/([\w-]{1,64})\/([\w-]{6,64})$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
    const grant = studentFileGrant(req, mm[1], mm[2]);
    if (!grant) return send(res, 404, '', { 'Cache-Control': 'no-store' });
    return serveFile(req, res, mm[2], url.searchParams.has('download'), grant.displayName);
  }
  if ((mm = /^\/_blob\/([A-Za-z0-9_-]{6,64})$/.exec(p)) && (m === 'GET' || m === 'HEAD')) {
    if (!isTeacher(req)) return send(res, 404, '', { 'Cache-Control': 'no-store' });
    return serveFile(req, res, mm[1], url.searchParams.has('download'));
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})\/(upload|submit|remove|check|reveal|push)$/.exec(p)) && m === 'POST') {
    return studentApi(req, res, mm[1], mm[2]);
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})\/practice-progress$/.exec(p)) && (m === 'GET' || m === 'POST')) {
    return practiceProgress(req, res, mm[1], url.searchParams.get('exam') === 'oge' ? 'oge' : 'ege');
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})\/practice-stats$/.exec(p)) && m === 'GET') {
    const link = Q.linkByTok.get(mm[1]);
    if (!link || !groupsForStudent(link.student_id).length) return json(res, 404, {error:'Кабинет недоступен.'});
    return json(res, 200, practiceStats(link.student_id));
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})\/practice$/.exec(p)) && m === 'GET') {
    const row = Q.linkByTok.get(mm[1]);
    if (!row) return json(res, 404, { error: 'Ссылка не найдена.' });
    const gids = new Set(groupsForStudent(row.student_id).map(g => g.id));
    if (!gids.size) return json(res, 404, { error: 'Доступ к кабинету закрыт.' });
    const catalogs = catalogsForGroups(gids);
    return json(res, 200, usesAdvancedCollection(catalogs) ?
      practiceRows('/student-files/' + row.student_id + '/advanced/', true) : []);
  }
  if ((mm = /^\/api\/s\/([A-Za-z0-9_-]{10,64})$/.exec(p)) && m === 'GET') {
    const data = studentPayload(mm[1]);
    if (data) return json(res, 200, data);
    const lrow = Q.linkByTok.get(mm[1]);
    if (lrow && isArchived(lrow.student_id)) return json(res, 403, { error: 'Доступ закрыт.', archived: true });
    return json(res, 404, { error: 'Ссылка не найдена.' });
  }

  /* --- дальше только для учителя --- */
  if (p.startsWith('/api/')) {
    if (!isTeacher(req)) return json(res, 401, { error: 'Нужно войти.' });
    if (p === '/api/link-previews' && m === 'GET') return json(res, 200, previews);
    if (m !== 'GET' && !String(req.headers['x-journal'] || '')) return json(res, 403, { error: 'Запрос отклонён.' });
    if (p === '/api/interactives' && m === 'GET') return json(res, 200, interactives.teacher());
    if (p === '/api/interactives' && m === 'POST') return json(res, 201, {id:interactives.install(await readJson(req, maxPack))});
    if (p === '/api/interactives/assign' && m === 'POST') {
      const { group, version, expected } = await readJson(req, 4096) || {};
      interactives.assign(group, version, expected);
      return json(res, 200, {ok:true});
    }
    if (p === '/api/interactives/results' && m === 'GET') return json(res, 200, {students:interactives.results(
      url.searchParams.get('version'), url.searchParams.get('group'))});
    if (p === '/api/practice-bank' && m === 'GET') return json(res, 200, practiceBankSummary());
    if ((mm = /^\/api\/practice-bank\/stats\/([A-Za-z0-9_-]{1,64})$/.exec(p)) && m === 'GET') {
      return json(res, 200, practiceStats(mm[1], true));
    }
    if (p === '/api/practice-bank/tasks' && m === 'GET') return json(res, 200, practiceRows('/t/practice-media/'));
    if (p === '/api/practice-bank/print-answers' && m === 'POST') {
      const body = await readJson(req, 4096);
      return printPracticeAnswers(res, body?.keys, getDoc('settings', PRACTICE_BANK)?.answers || {}, () => true);
    }
    if (p === '/api/practice-bank/archive' && m === 'POST') {
      return json(res, 200, putPracticeArchive(await readBody(req, 25 * 1024 * 1024)));
    }
    if (p === '/api/practice-bank/answers' && m === 'POST') {
      const body = await readJson(req);
      if (typeof body?.text !== 'string') return json(res, 400, {error:'Нужен список ответов.'});
      return json(res, 200, putPracticeAnswers(body.text));
    }
    if (p === '/api/logout-all' && m === 'POST') {
      db.exec('DELETE FROM sessions');
      res.setHeader('Set-Cookie','sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
      return json(res,200,{ok:true});
    }
    if (p === '/api/backup-status' && m === 'GET') {
      try { return json(res,200,JSON.parse(fs.readFileSync(path.join(DATA_DIR,'backup-status.json'),'utf8'))); }
      catch(e) { return json(res,200,{ok:null}); }
    }

    if (p === '/api/student-cabinet') {
      if (m === 'GET') return json(res, 200, getDoc('settings', CABINET_SETTINGS) || {});
      if (m === 'PATCH') {
        updateCabinetSettings(await readJson(req));
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/landing-content' && m === 'PATCH') {
      const body = await readJson(req, 512 * 1024);
      const texts = landingContent.update(landingOverrides(), body?.changes);
      putDoc('settings', LANDING_SETTINGS, {texts});
      return json(res, 200, {ok:true});
    }

    if ((mm = /^\/api\/docs\/([a-z]+)$/.exec(p)) && m === 'GET') {
      if (!COLLS.has(mm[1])) return json(res, 404, { error: 'Нет такой коллекции.' });
      return json(res, 200, { docs: allDocs(mm[1]) });
    }
    if ((mm = /^\/api\/docs\/([a-z]+)\/([A-Za-z0-9_-]{1,64})$/.exec(p))) {
      const [, coll, id] = mm;
      if (!COLLS.has(coll)) return json(res, 404, { error: 'Нет такой коллекции.' });
      if (m === 'PUT') {
        const body = await readJson(req);
        if (!isPlain(body)) return json(res, 400, { error: 'Нужен объект.' });
        if (coll === 'vscores' && !getDoc('variants', String(body.variantId || '')))
          return json(res, 404, { error: 'Вариант не найден.' });
        const cur = coll === 'lessons' || coll === 'submissions' || coll === 'variants' ? getDoc(coll, id) : null;
        if (coll === 'variants') setVariantNumber(id, body, cur);
        putDoc(coll, id, body);
        notifyStudentDocument(coll, id, cur, body);
        return json(res, 200, { ok: true });
      }
      if (m === 'PATCH') {
        const body = await readJson(req);
        const cur = getDoc(coll, id);
        if (!cur) return json(res, 404, { error: 'Документ не найден.' });
        const next = merge(coll === 'lessons' || coll === 'submissions' || coll === 'variants' ? structuredClone(cur) : cur, body);
        if (coll === 'variants') setVariantNumber(id, next, cur);
        putDoc(coll, id, next);
        notifyStudentDocument(coll, id, cur, next);
        return json(res, 200, { ok: true });
      }
      if (m === 'DELETE') {
        if (coll === 'variants') deleteVariant(id);
        else Q.del.run(coll, id);
        return json(res, 200, { ok: true });
      }
    }
    if (p === '/api/files' && m === 'POST') {
      const buf = await readBody(req, 25 * 1024 * 1024);
      if (!buf.length) return json(res, 400, { error: 'Пустой файл.' });
      let name = 'файл';
      try { name = decodeURIComponent(String(req.headers['x-filename'] || 'файл')); } catch {}
      return json(res, 200, storeFile(buf, name, req.headers['content-type']));
    }
    if ((mm = /^\/api\/files\/([A-Za-z0-9_-]{6,64})$/.exec(p)) && m === 'DELETE') {
      Q.fileDel.run(mm[1]);
      fs.rm(path.join(FILES_DIR, mm[1]), { force: true }, () => {});
      return json(res, 200, { ok: true });
    }
    if (p === '/api/links' && m === 'GET') {
      const out = {}; Q.linkAll.all().forEach(r => { out[r.student_id] = r.token; });
      return json(res, 200, { links: out });
    }
    if ((mm = /^\/api\/links\/([A-Za-z0-9_-]{1,64})$/.exec(p)) && m === 'POST') {
      return json(res, 200, { token: ensureLink(mm[1], url.searchParams.has('new')) });
    }
    if (p === '/api/push' && m === 'GET') {
      return json(res, 200, { key: push.publicKey(), devices: push.count(), on: push.has(url.searchParams.get('endpoint')) });
    }
    if (p === '/api/push/subscribe' && m === 'POST') {
      const body = await readJson(req);
      const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost').split(',')[0].trim();
      const n = push.subscribe(body.subscription, /^(localhost|127\.|\[::1\])/.test(host) ? 'mailto:noreply@example.com' : 'https://' + host, body.device);
      return json(res, 200, { devices: n });
    }
    if (p === '/api/push/unsubscribe' && m === 'POST') {
      const body = await readJson(req);
      push.unsubscribe(String(body.endpoint || ''));
      return json(res, 200, { devices: push.count() });
    }
    if (p === '/api/push/test' && m === 'POST') {
      const r = await push.notify({ title: 'Журнал', body: 'Уведомления работают. Сюда будут приходить новые работы и результаты вариантов.', url: '/t/', tag: 'test' });
      return json(res, 200, r);
    }
    if (p === '/api/variants/import' && m === 'POST') {
      const exam = url.searchParams.get('exam') ?? 'ege';
      if (exam !== 'ege' && exam !== 'oge') throw invalid('Выберите ЕГЭ или ОГЭ.');
      const buf = await readBody(req, 300 * 1024 * 1024);
      return json(res, 200, importVariants(buf, exam));
    }
    if ((mm = /^\/api\/variants\/([A-Za-z0-9_-]{1,64})\/solution$/.exec(p)) && m === 'POST') {
      const buf = await readBody(req, 25 * 1024 * 1024);
      let name = 'Ответы и решения.pdf';
      try { name = decodeURIComponent(String(req.headers['x-filename'] || name)).slice(0,200); } catch {}
      return json(res, 200, {solutionPdf:putVariantSolution(mm[1], buf, name)});
    }
    if (p === '/api/import' && m === 'POST') {
      const buf = await readBody(req, 1024 * 1024 * 1024);
      return json(res, 200, importArchive(buf,url.searchParams.has('preview')?null:req.headers['x-import-confirm']));
    }
    return json(res, 404, { error: 'Не найдено.' });
  }
  return page(res, 'notfound.html');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(err => {
    const status = err.status || 500;
    if (status === 500) console.error(new Date().toISOString(), req.method, 'request failed', err.name, err.code || 'internal');
    if (!res.headersSent) json(res, status, { error: status === 413 ? 'Файл слишком большой.' : (err.status ? err.message : 'Ошибка на сервере.') });
    else res.end();
  });
});
server.requestTimeout = 15 * 60e3;
initializeVariantNumbers();
server.listen(PORT, HOST, () => console.log(`Журнал запущен: http://${HOST}:${server.address().port}  (данные: ${DATA_DIR})`));
