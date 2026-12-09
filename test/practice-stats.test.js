'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawn} = require('node:child_process');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {score} = require('../public/static/variant-progress');

test('bank statistics count distinct tasks, keep solved results and separate students and sources', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-bank-stats-'));
  const root = path.join(__dirname, '..');
  const proc = spawn(process.execPath, [path.join(root, 'server/server.js')], {
    env:{...process.env, HOST:'127.0.0.1', PORT:'0', DATA_DIR:dir}, stdio:['ignore','pipe','inherit'],
  });
  const exited = once(proc, 'exit');
  t.after(async () => {
    proc.kill();
    await exited;
    fs.rmSync(dir, {recursive:true, force:true});
  });
  const ready = AbortSignal.timeout(10000);
  let base, log = '';
  while (!base) {
    const [chunk] = await Promise.race([
      once(proc.stdout, 'data', {signal:ready}), exited.then(() => { throw Error('Server exited'); }),
    ]);
    log += chunk;
    base = log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
  }
  const db = new DatabaseSync(path.join(dir, 'journal.db'));
  const pupils = ['first','second','archived'].map(id => ({id, token:randomUUID()}));
  try {
    const docs = db.prepare('INSERT INTO docs(coll,id,data,updated) VALUES(?,?,?,?)');
    docs.run('groups', 'example', JSON.stringify({students:pupils.slice(0,2).map(({id}) => ({id}))}), Date.now());
    const link = db.prepare('INSERT INTO student_links(student_id,token,created) VALUES(?,?,?)');
    for (const pupil of pupils) link.run(pupil.id, pupil.token, Date.now());
    const source = fs.readFileSync(path.join(root,'public/static/ege-catalog/fipi-data.js'),'utf8');
    const tasks = JSON.parse(source.slice(source.indexOf('{'),source.lastIndexOf('}')+1)).tasks;
    const [one,two] = tasks.filter(task => task.exam_number === 8);
    docs.run('practice','first',JSON.stringify({
      ['fipi:' + one.guid]:{attempts:4, solvedAt:1, lastCorrect:false},
      ['fipi:' + two.guid]:{attempts:1, solvedAt:null, lastCorrect:false},
      'advanced:pif-08-009-dz':{attempts:2, solvedAt:1, lastCorrect:true},
      'oge:0253BC1E53BB89B94D285FCC08EADCE8':{attempts:1, solvedAt:1, lastCorrect:true},
    }),Date.now());
  } finally { db.close(); }
  const get = pupil => fetch(base+'/api/s/'+pupil.token+'/practice-stats');
  const response = await get(pupils[0]);
  assert.equal(response.status,200);
  const rows = await response.json();
  assert.equal(rows.length,3);
  assert.deepEqual(rows.find(r => r.source === 'fipi'),{source:'fipi',number:8,tried:2,solved:1,attempts:5});
  assert.deepEqual(rows.find(r => r.source === 'advanced'),{source:'advanced',number:8,tried:1,solved:1,attempts:2});
  assert.deepEqual(rows.find(r => r.source === 'oge'),{source:'oge',number:6,tried:1,solved:1,attempts:1});
  assert.deepEqual(await (await get(pupils[1])).json(),[]);
  assert.equal((await get(pupils[2])).status,404);
  assert.equal((await fetch(base+'/api/practice-bank/stats/first')).status,401);
});

test('variant conversion uses the first attempt, pending grades and zero grades', () => {
  const result = {first:1,total:2,count:2,solved:['1','2']};
  const scale = [0,12,24,36,48];
  assert.equal(score(result,true,null,scale).primary,null);
  assert.equal(score(result,true,0,scale).secondary,12);
  assert.equal(score(result,true,3,scale).secondary,48);
  assert.equal(score(result,false,null,[]).secondary,null);
  assert.equal(score({...result,first:0},false,null,scale).secondary,0);
});
