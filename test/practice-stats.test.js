'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const {once} = require('node:events');
const {DatabaseSync} = require('node:sqlite');
const {score} = require('../public/static/variant-progress');

test('bank statistics count distinct tasks, keep solved results and separate students and sources', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-bank-stats-'));
  const root = path.join(__dirname, '..');
  const password = randomUUID();
  assert.equal(spawnSync(process.execPath, [path.join(root, 'server/server.js'),'set-password'], {
    env:{...process.env, DATA_DIR:dir}, input:password,
  }).status, 0);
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
  let firstKey, secondKey;
  const ogeKey = 'oge:0253BC1E53BB89B94D285FCC08EADCE8';
  try {
    const docs = db.prepare('INSERT INTO docs(coll,id,data,updated) VALUES(?,?,?,?)');
    docs.run('groups', 'example', JSON.stringify({students:pupils.slice(0,2).map(({id}) => ({id}))}), Date.now());
    const link = db.prepare('INSERT INTO student_links(student_id,token,created) VALUES(?,?,?)');
    for (const pupil of pupils) link.run(pupil.id, pupil.token, Date.now());
    const source = await (await fetch(base+'/static/ege-catalog/fipi-data.js')).text();
    assert.ok(!source.includes('Значение производной по наклону касательной'));
    assert.ok(source.includes('Тригонометрические уравнения'));
    const tasks = JSON.parse(source.slice(source.indexOf('{'),source.lastIndexOf('}')+1)).tasks;
    const [one,two] = tasks.filter(task => task.exam_number === 8 && task.answer_type === 'Краткий ответ');
    firstKey = 'fipi:'+one.guid;
    secondKey = 'fipi:'+two.guid;
    docs.run('settings','practice-bank',JSON.stringify({answers:{[firstKey]:'0|0.0',[secondKey]:'-0.4',[ogeKey]:'-0.62'}}),Date.now());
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
  const totals = rows.map(({tasks,...row}) => row);
  assert.deepEqual(totals.find(r => r.source === 'fipi'),{source:'fipi',number:8,tried:2,solved:1,attempts:5});
  assert.deepEqual(totals.find(r => r.source === 'advanced'),{source:'advanced',number:8,tried:1,solved:1,attempts:2});
  assert.deepEqual(totals.find(r => r.source === 'oge'),{source:'oge',number:6,tried:1,solved:1,attempts:1});
  assert.equal(rows.find(r => r.source === 'oge').tasks[0].firstSolvedAttempt,1);
  assert.equal(rows.find(r => r.source === 'fipi').tasks.find(task => task.solved).firstSolvedAttempt,null);
  assert.ok(rows.find(r => r.source === 'fipi').tasks.find(task => task.solved).description);
  assert.ok(!Object.hasOwn(rows.find(r => r.source === 'fipi').tasks.find(task => !task.solved), 'description'));
  assert.deepEqual(await (await get(pupils[1])).json(),[]);
  assert.equal((await get(pupils[2])).status,404);
  assert.equal((await fetch(base+'/api/practice-bank/stats/first')).status,401);
  const login = await fetch(base+'/login',{method:'POST',body:JSON.stringify({password})});
  const teacher = await fetch(base+'/api/practice-bank/stats/first',{
    headers:{Cookie:login.headers.get('set-cookie').split(';')[0]},
  });
  const teacherTasks = (await teacher.json()).find(r=>r.source==='fipi').tasks;
  assert.ok(teacherTasks.find(task=>!task.solved).description);
  const post = (url,body) => fetch(base+url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  const reveal = (url,key) => post(url,{key,action:'reveal'});
  const bank = '/api/s/'+pupils[0].token+'/practice-progress';
  const otherBank = '/api/s/'+pupils[1].token+'/practice-progress';
  const print = (url,keys) => post(url,{action:'print',keys});
  assert.deepEqual(await (await print('/api/fipi-practice',[firstKey,secondKey,ogeKey])).json(),{answers:{[firstKey]:'0',[secondKey]:'-0.4'}});
  assert.deepEqual(await (await print('/api/oge-practice',[firstKey,ogeKey])).json(),{answers:{[ogeKey]:'-0.62'}});
  assert.equal((await print('/api/practice-bank/print-answers',[secondKey])).status,401);
  assert.deepEqual(await (await print(bank,[firstKey,secondKey])).json(),{answers:{[firstKey]:'0'}});
  assert.deepEqual(await (await reveal('/api/fipi-practice',firstKey)).json(),{answer:'0'});
  assert.deepEqual(await (await reveal('/api/oge-practice',ogeKey)).json(),{answer:'-0.62'});
  assert.equal((await reveal('/api/fipi-practice','advanced:pif-08-009-dz')).status,400);
  assert.equal((await reveal('/api/fipi-practice',ogeKey)).status,400);
  assert.equal((await reveal(bank,secondKey)).status,403);
  await post(bank,{key:secondKey,answer:'3'});
  assert.equal((await reveal(bank,secondKey)).status,403);
  assert.equal((await (await post(bank,{key:secondKey,answer:'4'})).json()).canReveal,true);
  assert.deepEqual((await (await fetch(base+bank)).json()).revealable,[secondKey]);
  assert.ok(!(await (await get(pupils[0])).json()).find(r=>r.source==='fipi').tasks.find(task=>!task.solved).description);
  assert.equal((await reveal(otherBank,secondKey)).status,403);
  assert.deepEqual(await (await print(bank,[secondKey])).json(),{answers:{}});
  assert.equal((await reveal(bank,firstKey)).status,403);
  for(let i=0;i<2;i++)assert.deepEqual(await (await reveal(bank,secondKey)).json(),{answer:'-0.4'});
  assert.deepEqual(await (await print(bank,[secondKey])).json(),{answers:{[secondKey]:'-0.4'}});
  assert.deepEqual(await (await print(otherBank,[secondKey])).json(),{answers:{}});
  let fipi=(await (await get(pupils[0])).json()).find(r=>r.source==='fipi');
  assert.equal(fipi.attempts,7);
  assert.equal(fipi.solved,1);
  assert.equal(fipi.tasks.find(task=>task.viewed).solved,false);
  assert.ok(fipi.tasks.find(task=>task.viewed).description);
  assert.equal((await (await post(bank,{key:secondKey,answer:'-0,4'})).json()).viewed,true);
  fipi=(await (await get(pupils[0])).json()).find(r=>r.source==='fipi');
  assert.equal(fipi.tasks.find(task=>task.viewed).firstSolvedAttempt,4);
  await post(otherBank,{key:secondKey,answer:'0'});
  await post(otherBank,{key:secondKey,answer:'-0,4'});
  await post(otherBank,{key:firstKey,answer:'0'});
  await post(otherBank,{key:firstKey,answer:'1'});
  const cards=(await (await get(pupils[1])).json())[0].tasks;
  assert.deepEqual(cards.map(task=>task.firstSolvedAttempt).sort(),[1,2]);
  assert.ok(cards.every(task=>task.solved && !task.viewed));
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
