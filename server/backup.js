'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

function writeJson(file, value) {
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
    fs.renameSync(tmp, file);
  } finally { fs.rmSync(tmp, { force: true }); }
}

function createBackup(dataDir, reason = 'nightly', destination) {
  const root = path.resolve(destination || path.join(dataDir, 'backups'));
  // An unavailable external mount must not silently become a local backup.
  if (destination) {
    if (!fs.statSync(root).isDirectory() || !fs.existsSync(path.join(root, '.journal-backup-target')))
      throw new Error('Внешнее хранилище резервных копий недоступно.');
  } else fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/:/g, '-');
  const prefix = 'journal-' + reason + '-';
  const name = prefix + stamp + '-' + crypto.randomBytes(3).toString('hex');
  const stage = fs.mkdtempSync(path.join(root, '.partial-'));
  let pins, lock, reader;
  try {
    pins = fs.mkdtempSync(path.join(dataDir, '.backup-files-'));
    const dbPath = path.join(dataDir, 'journal.db');
    lock = new DatabaseSync(dbPath, {readOnly:false});
    lock.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    reader = new DatabaseSync(dbPath, {readOnly:true});
    const snapshot = path.join(stage, 'journal.db');
    reader.exec("VACUUM INTO '" + snapshot.replace(/'/g, "''") + "'");
    const rows = reader.prepare('SELECT id,size FROM files').all();
    for (const {id,size} of rows) {
      if (!/^[\w-]{6,64}$/.test(id)) throw new Error('Некорректное имя вложения в базе.');
      const pin = path.join(pins,id);
      fs.linkSync(path.join(dataDir,'files',id),pin);
      if (fs.statSync(pin).size !== size) throw new Error('Размер вложения отличается от записи в базе.');
    }
    for (const file of ['config.json','push.json']) {
      const source = path.join(dataDir,file);
      if (file === 'push.json' && !fs.existsSync(source)) continue;
      const config = JSON.parse(fs.readFileSync(source,'utf8'));
      if (file === 'config.json' && (!config.hash || !config.salt)) throw new Error('Не удалось сохранить настройки входа.');
      writeJson(path.join(stage,file),config);
    }
    lock.exec('COMMIT'); reader.close(); reader=null; lock.close(); lock=null;

    fs.mkdirSync(path.join(stage,'files'),{mode:0o700});
    // Immutable file IDs allow consecutive snapshots on one volume to share bytes.
    const previous = fs.readdirSync(root).filter(n => n.startsWith(prefix)).sort().pop();
    for (const {id,size} of rows) {
      const target = path.join(stage,'files',id);
      const old = previous && path.join(root,previous,'files',id);
      if (old && fs.existsSync(old) && fs.statSync(old).size === size) {
        try { fs.linkSync(old,target); continue; } catch (e) { if (!['EXDEV','ENOTSUP','EPERM','EMLINK'].includes(e.code)) throw e; }
      }
      fs.copyFileSync(path.join(pins,id),target,fs.constants.COPYFILE_FICLONE);
    }
    const check = new DatabaseSync(snapshot);
    try {
      if (check.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw new Error('Ошибка проверки базы в копии.');
      // A restored installation requires a fresh teacher login.
      check.exec('DELETE FROM sessions; PRAGMA journal_mode=DELETE');
    } finally { check.close(); }
    writeJson(path.join(stage,'manifest.json'),{version:1,created:new Date().toISOString(),reason,files:rows.length});
    fs.renameSync(stage,path.join(root,name));
    const keep = reason === 'nightly' ? 14 : 3;
    const pattern = /^journal-(nightly|preimport)-\d{4}-\d{2}-\d{2}T[\d.-]+Z-[a-f0-9]{6}$/;
    for (const old of fs.readdirSync(root).filter(n=>n.startsWith(prefix) && pattern.test(n)).sort().reverse().slice(keep))
      fs.rmSync(path.join(root,old),{recursive:true,force:true});
    return path.join(root,name);
  } finally {
    if (reader) reader.close();
    if (lock) lock.close();
    if (pins) fs.rmSync(pins,{recursive:true,force:true});
    fs.rmSync(stage,{recursive:true,force:true});
  }
}

function runNightly(dataDir, externalDir) {
  const statusFile=path.join(dataDir,'backup-status.json');
  try {
    const local = createBackup(dataDir);
    if (externalDir) createBackup(dataDir,'nightly',externalDir);
    writeJson(statusFile,{ok:true,at:Date.now(),external:!!externalDir});
    return local;
  } catch (e) {
    writeJson(statusFile,{ok:false,at:Date.now()});
    throw e;
  }
}
module.exports={ createBackup, runNightly, writeJson };
if (require.main === module) {
  process.umask(0o077);
  const dataDir=path.resolve(process.env.DATA_DIR || path.join(__dirname,'..','data'));
  console.log('Полная копия сохранена:',runNightly(dataDir,process.env.JOURNAL_BACKUP_DIR));
}
