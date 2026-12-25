'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');
const {spawn,spawnSync}=require('node:child_process');
const {once}=require('node:events');
const {runNightly}=require('../server/backup');
const {matchingStep}=require('../server/totp');
const root=path.join(__dirname,'..');
const server=path.join(root,'server/server.js');

async function start(dir, preload) {
  const args=['--no-warnings', ...(preload ? ['--require', preload] : []), server];
  const proc=spawn(process.execPath,args,{env:{...process.env,PORT:'0',HOST:'127.0.0.1',DATA_DIR:dir},stdio:['ignore','pipe','inherit']});
  const exit=once(proc,'exit');
  let log='', timer;
  try {
    const port=await Promise.race([new Promise(resolve=>proc.stdout.on('data',chunk=>{
      log+=chunk; const m=/http:\/\/127\.0\.0\.1:(\d+)/.exec(log); if(m)resolve(m[1]);
    })),exit.then(()=>{throw Error('Server exited');}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Start timeout')),8000);})]);
    return {request:(url,opts)=>fetch('http://127.0.0.1:'+port+url,opts),stop:async()=>{proc.kill();await exit;}};
  } catch(e) {proc.kill();throw e;} finally {clearTimeout(timer);}
}
function setPassword(dir,password) {
  const r=spawnSync(process.execPath,[server,'set-password'],{env:{...process.env,DATA_DIR:dir},input:password,encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
}
function storedZip(entries) {
  const html=fs.readFileSync(path.join(root,'public/teacher.html'),'utf8');
  const source=html.slice(html.indexOf('var CRC_T='),html.indexOf('function openExport()'));
  return vm.runInNewContext(source+'\nzipBuild(entries)',{Uint8Array,Uint32Array,TextEncoder,Blob,entries});
}
test('TOTP accepts the standard reference vector',()=>{
  assert.equal(matchingStep('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ','287082',59000),1);
});
test('student push routes each event only to devices opted into it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-student-push-'));
  const log = path.join(dir, 'sent.log');
  const preload = path.join(dir, 'mock-push.cjs');
  fs.writeFileSync(preload, `global.fetch = async endpoint => {
    require('node:fs').appendFileSync(${JSON.stringify(log)}, new URL(endpoint).pathname + '\\n');
    return { status: 201 };
  };`);
  const password = crypto.randomUUID();
  setPassword(dir, password);
  const app = await start(dir, preload);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {'X-Journal':'1', Cookie:login.headers.get('set-cookie').split(';')[0]};
  assert.equal((await app.request('/api/link-previews')).status,401);
  for (const ua of ['TelegramBot (like TwitterBot)','facebookexternalhit/1.1','vkShare']) {
    const options = {headers:{'User-Agent':ua}};
    const preview = await (await app.request('/math',options)).text();
    assert.ok(Buffer.byteLength(preview)<3000);
    assert.match(preview, /og:image" content="https:\/\/helenmath.ru\/static\/helenmath\/card.jpg"/);
    assert.match(preview, /<\/head>.*<\/html>/);
    assert.equal((await app.request('/static/helenmath/card.jpg',options)).status,200);
  }
  const checks = await (await app.request('/api/link-previews',{headers})).json();
  for (const service of ['Telegram','Meta','VK']) {
    assert.equal(checks[service]['/math'].status,200);
    assert.equal(checks[service].image.status,200);
  }
  async function send(url, method, data, headers) {
    const res = await app.request(url, {method, headers, body:JSON.stringify(data)});
    assert.equal(res.status, 200);
    return res.json();
  }
  await send('/api/docs/groups/class','PUT',{name:'Class',students:[{id:'one',name:'One'},{id:'two',name:'Two'}]},headers);
  const one = (await send('/api/links/one','POST',{},headers)).token;
  const two = (await send('/api/links/two','POST',{},headers)).token;
  async function subscribe(token, device, events) {
    const key = crypto.createECDH('prime256v1');
    key.generateKeys();
    return send('/api/s/'+token+'/push','POST',{
      events, subscription:{endpoint:'https://fcm.googleapis.com/'+device,keys:{
        p256dh:key.getPublicKey().toString('base64url'),auth:crypto.randomBytes(16).toString('base64url'),
      }},
    });
  }
  await subscribe(one,'first-materials',['materials']);
  await subscribe(one,'first-feedback',['feedback']);
  await subscribe(two,'second-homework',['homework']);
  await subscribe(two,'second-feedback',['feedback']);
  await send('/api/docs/lessons/math','PUT',{groupId:'class', date:'2026-01-15', hw:'Exercise 1'},headers);
  await send('/api/docs/lessons/math','PATCH',{video:'https://example.test/recording'},headers);
  await send('/api/docs/lessons/math','PATCH',{video:'https://example.test/recording'},headers);
  await send('/api/docs/submissions/math_one','PUT',{studentId:'one',lessonId:'math'},headers);
  await send('/api/docs/submissions/math_one','PATCH',{fb:{at:1,text:'Good'}},headers);
  await send('/api/docs/submissions/math_one','PATCH',{fb:{at:1,text:'Good'}},headers);
  assert.deepEqual(fs.readFileSync(log,'utf8').trim().split('\n'), ['/second-homework','/first-materials','/first-feedback']);
});
test('January intensive expires after the second day in Moscow', t => {
  const {render} = require('../server/landing-content');
  const end = Date.parse('2027-01-11T00:00:00+03:00');
  const clock = t.mock.method(Date, 'now', () => end - 1);
  assert.match(render(), /id="intensive"/);
  assert.match(render({}, true), /data-edit-key="intensive-title"/);
  clock.mock.mockImplementation(() => end);
  assert.doesNotMatch(render(), /id="intensive"/);
  assert.match(render(), /id="headline"/);
});

test('public landing, catalog and protected journal are reachable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-public-'));
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const landing = await app.request('/');
  assert.equal(landing.status, 200);
  const html = await landing.text();
  for (const path of ['/', '/math']) {
    const body = await (await app.request(path)).text();
    assert.ok(body.includes('property="og:url" content="https://helenmath.ru'+path+'"'));
    assert.ok(body.includes('property="og:image" content="https://helenmath.ru/static/helenmath/card.jpg"'));
    assert.equal(Number((await app.request(path,{method:'HEAD'})).headers.get('content-length')), Buffer.byteLength(body));
  }
  assert.match((await app.request('/robots.txt')).headers.get('content-type'), /^text\/plain/);
  const cover = await app.request('/static/helenmath/card.jpg',{method:'HEAD'});
  assert.equal(cover.headers.get('content-type'),'image/jpeg');
  assert.ok(Number(cover.headers.get('content-length')) > 0);
  assert.match(html, /href="\/login">Вход для преподавателя/u);
  assert.match(html, /href="\/static\/ege-catalog\/index\.html">ЕГЭ профиль/u);
  assert.match(html, /href="\/static\/oge-catalog\/index\.html">ОГЭ/u);
  const catalog = await app.request('/static/ege-catalog/index.html');
  assert.equal(catalog.status, 200);
  assert.match(catalog.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await catalog.text(), /value="fipi" selected/);
  const assetDir = path.join(root, 'public/static/ege-catalog/assets');
  const gif = fs.readdirSync(assetDir).find(name => name.endsWith('.gif'));
  const image = await app.request('/static/ege-catalog/assets/' + gif);
  assert.equal(image.headers.get('content-type'), 'image/gif');
  const journal = await app.request('/t/', {redirect:'manual'});
  assert.equal(journal.status, 302);
  assert.equal(journal.headers.get('location'), '/login');
});
test('only the teacher can edit landing texts; public pages render safe saved text', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-landing-editor-'));
  const password = crypto.randomUUID();
  setPassword(dir,password);
  let app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const editor = await app.request('/t/site',{redirect:'manual'});
  assert.equal(editor.status,302);
  const change={changes:{'group-alpha-description':{before:
    'Для тех, кто нацелен на 90 баллов и выше на профильном ЕГЭ. Первую часть мы уже прошли. Сейчас решаем задачи второй части и учимся оформлять развёрнутые решения.',
    value:'Новое описание <script>опасный текст</script>\nВторая строка'},'group-alpha-availability':{before:'1 свободное место',value:'Мест нет'}}};
  const patch=(body,headers={})=>app.request('/api/landing-content',{method:'PATCH',headers,body:JSON.stringify(body)});
  assert.equal((await patch(change)).status,401);
  const login=await app.request('/login',{method:'POST',body:JSON.stringify({password})});
  const Cookie=login.headers.get('set-cookie').split(';')[0];
  const headers={Cookie,'X-Journal':'1'};
  const draft=await app.request('/t/site',{headers});
  assert.equal(draft.status,200);
  assert.equal(draft.headers.get('cache-control'),'no-store');
  assert.match(await draft.text(), /data-edit-key="group-alpha-description"/);
  assert.equal((await patch(change,{Cookie})).status,403);
  assert.equal((await patch(change,headers)).status,200);
  assert.equal((await patch(change,headers)).status,409);
  assert.equal((await patch({changes:{unknown:{before:'',value:'x'}}},headers)).status,400);
  assert.equal((await patch({changes:{'group-alpha-availability':{before:'Мест нет',value:'x'.repeat(81)}}},headers)).status,400);
  for (const url of ['/','/math']) {
    const body=await (await app.request(url)).text();
    assert.ok(body.includes('Новое описание &lt;script&gt;опасный текст&lt;/script&gt;<br>Вторая строка'));
    assert.ok(!body.includes('<script>опасный текст</script>'));
    assert.equal((body.match(/Мест нет/g)||[]).length,2);
    assert.ok(!body.includes('landing-editor-save'));
    assert.ok(!body.includes('data-edit-key'));
  }
  const updated=await (await app.request('/t/site',{headers})).text();
  assert.ok(updated.includes('Новое описание &lt;script&gt;опасный текст&lt;/script&gt;\nВторая строка'));
  await app.stop();
  app=await start(dir);
  assert.ok((await (await app.request('/')).text()).includes('Мест нет'));
});
test('ОГЭ uses its own group access, shared conditions and answer formats', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-oge-'));
  const password = crypto.randomUUID();
  setPassword(dir, password);
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {Cookie:login.headers.get('set-cookie').split(';')[0], 'X-Journal':'1'};
  const send = (url, body, access={}, method='POST') =>
    app.request(url, {method, headers:{...access,'Content-Type':'application/json'}, body:JSON.stringify(body)});
  const read = async response => {
    assert.equal(response.status, 200);
    return response.json();
  };
  await read(await send('/api/docs/groups/g-oge',{name:'Омикрон',students:[{id:'pupil',name:'ОГЭ'},{id:'both',name:'Both'}]},headers,'PUT'));
  await read(await send('/api/docs/groups/g-ege',{name:'Альфа',students:[{id:'ege',name:'ЕГЭ'},{id:'both',name:'Both'}]},headers,'PUT'));
  await read(await send('/api/docs/groups/g-legacy',{name:'Школьники',students:[{id:'default',name:'Other'}]},headers,'PUT'));
  await read(await send('/api/docs/groups/g-opaque',{name:'Группа',students:[{id:'marked',name:'Marked'}]},headers,'PUT'));
  await read(await send('/api/docs/catalogs/c-oge',{name:'Математика',exam:'oge',groups:['g-opaque'],tasks:[]},headers,'PUT'));
  const link = async id => (await read(await app.request('/api/links/'+id, {method:'POST',headers}))).token;
  const pupil = await link('pupil'), ege = await link('ege'), both = await link('both');
  for (const [token, expected] of [[pupil,['oge']],[ege,['ege']],[both,['ege','oge']],
    [await link('default'),['ege']],[await link('marked'),['oge']]]) {
    assert.deepEqual((await read(await app.request('/api/s/'+token))).practicePrograms, expected);
  }
  const publicPage = await app.request('/static/oge-catalog/index.html');
  assert.match(await publicPage.text(), /data-exam="oge"/);
  assert.match(publicPage.headers.get('content-security-policy'), /script-src 'self'/);
  assert.match(await (await app.request('/s/'+pupil+'/practice?embedded=1')).text(), /data-exam="oge"/);
  assert.match(await (await app.request('/s/'+ege+'/practice?embedded=1&exam=oge')).text(), /<base href="\/static\/ege-catalog\/">/);

  const data = await (await app.request('/static/oge-catalog/catalog-data.js')).text();
  const bank = JSON.parse(data.slice(data.indexOf('{'), data.lastIndexOf('}') + 1));
  assert.equal(bank.tasks.length, 3884);
  assert.equal(bank.scenarios.length, 38);
  assert.deepEqual([...new Set(bank.tasks.map(task => task.exam_number))].sort((a,b) => a-b),
    Array.from({length:25}, (_, i) => i+1));
  assert.equal(bank.tasks.find(task => task.id === '45B944')?.exam_number, 19);
  assert.ok(bank.tasks.every(task => Boolean(task.scenario_guid) === (task.exam_number <= 5)));
  assert.ok(bank.tasks.every(task => !Object.hasOwn(task, 'answer')));
  const types = await app.request('/static/oge-catalog/types.js');
  assert.equal(types.status, 200);
  const sandbox = {window:{}};
  vm.runInNewContext(await types.text(), sandbox);
  const taskTypes = sandbox.window.HelenMathOgeTypes;
  assert.deepEqual(Array.from(taskTypes.flat()).sort(), bank.tasks.map(task => task.id.toUpperCase()).sort());
  const typeOf = code => taskTypes.findIndex(group => group.includes(code));
  assert.equal(typeOf('47661F'), typeOf('800087')); // Annual mobile plan costs.
  assert.equal(typeOf('8DDF65'), typeOf('9A1C92')); // Best home internet plan.
  assert.notEqual(typeOf('47661F'), typeOf('8DDF65'));
  assert.notEqual(typeOf('7C9302'), typeOf('3208D4')); // Washing machines and internet plans.
  assert.equal(typeOf('F4404E'), typeOf('07B4DD')); // Extract a common factor from a quadratic.
  assert.notEqual(typeOf('F4404E'), typeOf('289E4B')); // The two factors are already given.
  assert.notEqual(typeOf('45B944'), typeOf('00DC26')); // Different combinations of geometry claims.
  assert.notEqual(typeOf('16CCD8'), typeOf('286410')); // Different given sides for the altitude.
  const fixture = Object.fromEntries(['number','digits','choice_set'].map(format =>
    [format, bank.tasks.find(task => task.answer_format === format)]));
  const answerKeys = {
    project:bank.project, count:3, answers:[
      {guid:fixture.number.guid.toLowerCase(), answer:'-42.375'},
      {guid:fixture.digits.guid, answer:'031'},
      {guid:fixture.choice_set.guid, answer:'134'},
    ],
  };
  await read(await send('/api/practice-bank/answers', {text:JSON.stringify(answerKeys)}, headers));
  const publicUrl='/api/oge-practice';
  const progressUrl='/api/s/'+pupil+'/practice-progress?exam=oge';
  const bankKeys=(await read(await app.request(publicUrl))).keys;
  assert.equal(bankKeys.length, 3);
  for (const [fmt, value, correct] of [
    ['number','-42,375',true],['number','-42.3750',true],['number','-42.37499999999',false],
    ['digits','031',true],['digits','31',false],['digits','013',false],
    ['choice_set','413',true],['choice_set','1433',false],
  ]) {
    const key='oge:'+fixture[fmt].guid;
    const result=await read(await send(publicUrl,{key,answer:value}));
    assert.equal(result.correct,correct);
  }
  const key='oge:'+fixture.number.guid;
  assert.equal((await send('/api/fipi-practice',{key,answer:'-42.375'})).status,400);
  assert.equal((await send('/api/s/'+ege+'/practice-progress?exam=oge',{key,answer:'-42.375'})).status,403);
  assert.equal((await read(await send(progressUrl,{key,answer:'-42,375'}))).correct,true);
  assert.deepEqual((await read(await app.request(progressUrl))).solved,[key]);
  assert.deepEqual((await read(await app.request(publicUrl))).solved,[]);
  assert.deepEqual((await read(await app.request('/api/s/'+both+'/practice-progress?exam=oge'))).solved,[]);
});
test('variant retries keep earlier results and the first score; bank files stay within assigned groups', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-practice-'));
  const password = crypto.randomUUID();
  setPassword(dir, password);
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {Cookie:login.headers.get('set-cookie').split(';')[0], 'X-Journal':'1'};
  const sendJson = (url, value, access={}, method='POST') =>
    app.request(url, {method, headers:{...access,'Content-Type':'application/json'}, body:JSON.stringify(value)});
  const put = async (collection, id, body) => {
    const response = await sendJson('/api/docs/' + collection + '/' + id, body, headers, 'PUT');
    assert.equal(response.status, 200);
  };
  await put('groups', 'math', {students:[{id:'pupil',name:'Example pupil'}]});
  await put('groups', 'other', {students:[{id:'outsider',name:'Other pupil'}]});
  await put('catalogs', 'math', {groups:['math'], advancedCollection:true, tasks:[]});
  await put('variants', 'example', {
    groups:['math'], part1:[{n:'1',answer:'42'}, {n:'2',answer:'7'}, {n:'3',answer:'0'}], part2:[],
  });
  const link = async id => (await (await app.request('/api/links/'+id, {method:'POST', headers})).json()).token;
  const pupil = await link('pupil'), outsider = await link('outsider');
  const check = async answers => (await (await sendJson('/api/s/'+pupil+'/check', {variantId:'example',answers})).json()).result;
  let result = await check({1:'42',2:'9'});
  assert.deepEqual([result.first,result.solved,result.mistakes,result.omitted], [1,['1'],['2'],['3']]);
  result = await check({2:'7'});
  assert.deepEqual([result.first,result.solved,result.mistakes,result.omitted], [1,['1','2'],[],['3']]);
  assert.equal(result.results['1'].answer,'42');
  result = await check({3:'0'});
  assert.deepEqual([result.first,result.solved,result.count], [1,['1','2','3'],3]);
  const tasks=[{id:'pif-02-007-a', exam_number:2, source_number:7, prototype_id:'hm/pif-02-007',
    prototype_title:'Векторы', catalog_order:1, role:'main', role_title:'Основная',
    images:[{src:'images/02/02-007-a.webp',alt:'Задание'}]}];
  const bank = storedZip([
    {name:'advanced-tasks.json',data:new TextEncoder().encode(JSON.stringify(tasks))},
    {name:'images/02/02-007-a.webp',data:Buffer.from('RIFF0000WEBP','ascii')},
  ]);
  const res = await app.request('/api/practice-bank/archive', {method:'POST',headers,body:bank});
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {tasks:1,answers:0});
  const archived = await (await app.request('/api/s/'+pupil+'/practice')).json();
  assert.equal(archived[0].id, 'pif-02-007-a');
  assert.deepEqual(await (await app.request('/api/s/'+outsider+'/practice')).json(), []);
  assert.equal((await app.request(archived[0].images[0].src)).status, 404);
  const cabinet = await app.request('/s/'+pupil+'/practice?embedded=1');
  const proof = cabinet.headers.get('set-cookie').split(';')[0];
  assert.equal((await app.request(archived[0].images[0].src, {headers:{Cookie:proof}})).headers.get('content-type'), 'image/webp');
  assert.equal((await sendJson('/api/practice-bank/answers',{text:'pif-02-007-a;28\n0A394E;82'},headers)).status, 200);
  assert.equal((await sendJson('/api/practice-bank/answers',{text:'wrong-code;2'},headers)).status, 400);
  const progressUrl='/api/s/'+pupil+'/practice-progress', key='advanced:pif-02-007-a';
  assert.equal((await sendJson(progressUrl,{key,answer:'28'})).status, 200);
  const practice = await (await app.request(progressUrl)).json();
  assert.deepEqual(Object.keys(practice).sort(), ['keys','solved']);
  assert.deepEqual(practice.solved, [key]);
  assert.equal((await sendJson('/api/s/'+outsider+'/practice-progress',{key,answer:'28'})).status, 400);
  const guid='02CE9BA2D02F8F89436C4BEFF746FE34', fipiKey='fipi:'+guid;
  const fipiAnswers={project:'AC437B34557F88EA4115D2F374B0A07B',count:1,answers:[
    {guid:guid.toLowerCase(),id:'unused-display-code',answer:'-1,25'},
  ]};
  assert.equal((await sendJson('/api/practice-bank/answers',{text:JSON.stringify(fipiAnswers)},headers)).status, 200);
  assert.equal((await sendJson('/api/practice-bank/answers',{text:JSON.stringify({...fipiAnswers,project:'other'})},headers)).status, 400);
  for (const [answer, correct] of [['-1.24',false],['-1,25',true],['−1.25',true]]) {
    const check = await (await sendJson(progressUrl,{key:fipiKey,answer})).json();
    assert.equal(check.correct,correct);
  }
  const publicUrl='/api/fipi-practice';
  const publicProgress = await (await app.request(publicUrl)).json();
  assert.deepEqual(Object.keys(publicProgress).sort(), ['keys','solved']);
  assert.ok(publicProgress.keys.includes(fipiKey));
  assert.ok(!publicProgress.keys.includes(key));
  for (const [answer, correct] of [['-1.24',false],['-1,25',true],['−1.25',true]]) {
    const response = await sendJson(publicUrl,{key:fipiKey,answer});
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {correct, solved:correct});
  }
  assert.equal((await sendJson(publicUrl,{key,answer:'28'})).status, 400);
  assert.deepEqual(await (await app.request(publicUrl)).json(), publicProgress);
  const savedProgress=await (await app.request(progressUrl)).json();
  assert.ok(savedProgress.solved.includes(fipiKey));
  assert.equal(Object.hasOwn(savedProgress,'answers'),false);
});
test('deleting a variant removes its results and unused task files only', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-delete-variant-'));
  const password = crypto.randomUUID();
  setPassword(dir, password);
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {Cookie:login.headers.get('set-cookie').split(';')[0], 'X-Journal':'1'};
  const put = async (coll, id, data) => {
    const res = await app.request('/api/docs/'+coll+'/'+id,{method:'PUT',headers,body:JSON.stringify(data)});
    assert.equal(res.status,200);
  };
  const upload = async () => {
    const res = await app.request('/api/files',{method:'POST',headers:{...headers,'Content-Type':'image/png'},body:Buffer.from('test image')});
    assert.equal(res.status,200);
    return res.json();
  };
  const unique = await upload(), shared = await upload();
  await put('groups','class',{name:'Alpha',students:[{id:'pupil',name:'Student'}]});
  const task = {n:'1',answer:'42'};
  await put('variants','first',{title:'First',groups:['class'],part1:[{...task,files:[unique,shared]}]});
  await put('variants','second',{title:'Second',groups:['class'],part1:[{...task,files:[shared]}]});
  for (const id of ['first','second']) {
    await put('attempts',id+'_pupil',{variantId:id,studentId:'pupil',attempts:[]});
    await put('vscores',id+'_pupil',{variantId:id,studentId:'pupil',score:2});
  }
  const link = await (await app.request('/api/links/pupil',{method:'POST',headers})).json();
  const endpoint = '/api/docs/variants/first';
  assert.equal((await app.request(endpoint,{method:'DELETE'})).status,401);
  for (let i=0;i<2;i++) assert.equal((await app.request(endpoint,{method:'DELETE',headers})).status,200);
  for (const coll of ['variants','attempts','vscores']) {
    const {docs} = await (await app.request('/api/docs/'+coll,{headers})).json();
    assert.deepEqual(docs.map(d=>d.id),[coll==='variants'?'second':'second_pupil']);
  }
  assert.equal((await app.request(unique.url,{headers})).status,404);
  assert.equal((await app.request(shared.url,{headers})).status,200);
  assert.equal(fs.existsSync(path.join(dir,'files',unique.id)),false);
  assert.deepEqual((await (await app.request('/api/s/'+link.token)).json()).variants.map(v=>v.id),['second']);
  assert.equal((await app.request(endpoint,{method:'PATCH',headers,body:JSON.stringify({title:'Stale'})})).status,404);
  assert.equal((await app.request('/api/docs/vscores/first_pupil',{method:'PUT',headers,body:JSON.stringify({variantId:'first',studentId:'pupil',score:3})})).status,404);
});
test('variant numbers stay unique and teacher answer keys are never sent to students', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-variant-key-'));
  const password = crypto.randomUUID();
  setPassword(dir, password);
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {Cookie:login.headers.get('set-cookie').split(';')[0], 'X-Journal':'1'};
  const put = async (coll,id,data) => {
    const res = await app.request('/api/docs/'+coll+'/'+id,{method:'PUT',headers,body:JSON.stringify(data)});
    assert.equal(res.status,200);
  };
  const patch = async (id,data) => {
    const res = await app.request('/api/docs/variants/'+id,{method:'PATCH',headers,body:JSON.stringify(data)});
    assert.equal(res.status,200);
  };
  const readVariants = async () => (await (await app.request('/api/docs/variants',{headers})).json()).docs;
  const documentPDF = Buffer.from('%PDF-1.4\nprivate teacher solution\n');
  const makeSpec = (set, solution=true) => ({title:'Вариант 5',set,source:'Private author',
    part1:[{n:'1',images:['source.png'],answer:'42'}],
    part2:[{n:'13',images:['source.png'],...(solution?{answer:'private second part answer'}:{})}],
    ...(solution?{solutionPdf:'teacher.pdf'}:{})});
  const zip = (...specs) => storedZip(specs.flatMap((spec,i)=>[
    {name:i+'/variant.json',data:new TextEncoder().encode(JSON.stringify(spec))},
    {name:i+'/source.png',data:Buffer.from('image')},
    {name:i+'/teacher.pdf',data:documentPDF},
  ]));
  const importZip = (body) => app.request('/api/variants/import',{method:'POST',headers,body});
  const first = await importZip(zip(makeSpec('Collection A'),makeSpec('Collection B')));
  assert.equal(first.status,200);
  let docs = await readVariants();
  const a=docs.find(x=>x.data.set==='Collection A'), b=docs.find(x=>x.data.set==='Collection B');
  assert.deepEqual([a.data.studentNumber,b.data.studentNumber],['5','5.2']);
  await put('groups','class',{name:'Class',students:[{id:'pupil',name:'Student'}]});
  await patch(b.id,{groups:['class']});
  const token=(await (await app.request('/api/links/pupil',{method:'POST',headers})).json()).token;
  const cabinet=await app.request('/s/'+token+'/');
  const proof=cabinet.headers.get('set-cookie').split(';')[0];
  const student=async () => (await (await app.request('/api/s/'+token)).json()).variants;
  const payload = await student();
  assert.deepEqual(payload.map(v=>v.title),['Вариант 5.2']);
  assert.equal(Object.hasOwn(payload[0],'set'),false);
  assert.equal(Object.hasOwn(payload[0],'solutionPdf'),false);
  assert.equal(Object.hasOwn(payload[0].part2[0],'answer'),false);
  assert.ok(!JSON.stringify(payload).includes('Private author'));
  assert.ok(!JSON.stringify(payload).includes('Collection B'));
  assert.ok(!JSON.stringify(payload).includes(b.data.solutionPdf.id));
  assert.equal((await app.request('/api/docs/variants')).status,401);
  assert.equal((await app.request(b.data.solutionPdf.url)).status,404);
  assert.equal((await app.request('/student-files/pupil/'+b.data.solutionPdf.id,{headers:{Cookie:proof}})).status,404);
  const condition=await app.request('/student-files/pupil/'+b.data.part2[0].files[0].id,{headers:{Cookie:proof}});
  assert.equal(condition.status,200);
  assert.match(decodeURIComponent(condition.headers.get('content-disposition')), /Задание 13\.png/);
  const pdfResponse=await app.request(b.data.solutionPdf.url,{headers});
  assert.equal(pdfResponse.status,200);
  assert.equal(pdfResponse.headers.get('content-type'),'application/pdf');
  assert.deepEqual(Buffer.from(await pdfResponse.arrayBuffer()),documentPDF);
  const legacy = await importZip(zip(makeSpec('Collection B',false)));
  assert.equal(legacy.status,200);
  docs = await readVariants();
  assert.equal(docs.length,2);
  const preserved=docs.find(x=>x.id===b.id).data;
  assert.equal(preserved.solutionPdf.id,b.data.solutionPdf.id);
  assert.equal(preserved.part2[0].answer,'private second part answer');
  assert.deepEqual(preserved.groups,['class']);
  const invalidZip=await importZip(zip(makeSpec('Collection C'),{...makeSpec('Collection B'),solutionPdf:'missing.pdf'}));
  assert.equal(invalidZip.status,400);
  assert.equal((await readVariants()).length,2);
  const endpoint='/api/variants/'+b.id+'/solution';
  assert.equal((await app.request(endpoint,{method:'POST',body:documentPDF})).status,401);
  assert.equal((await app.request(endpoint,{method:'POST',headers,body:'invalid'})).status,400);
  assert.equal((await readVariants()).find(x=>x.id===b.id).data.solutionPdf.id,b.data.solutionPdf.id);
  const replacement=await app.request(endpoint,{method:'POST',headers:{...headers,'X-Filename':encodeURIComponent('new.pdf')},body:documentPDF});
  assert.equal(replacement.status,200);
  const newFile=(await replacement.json()).solutionPdf;
  assert.notEqual(newFile.id,b.data.solutionPdf.id);
  assert.equal((await app.request(b.data.solutionPdf.url,{headers})).status,404);
  assert.equal((await app.request('/student-files/pupil/'+newFile.id,{headers:{Cookie:proof}})).status,404);
  assert.equal((await app.request('/api/docs/variants/'+a.id,{method:'DELETE',headers})).status,200);
  assert.deepEqual((await student()).map(v=>v.title),['Вариант 5.2']);
  assert.equal((await app.request('/api/docs/variants/'+b.id,{method:'DELETE',headers})).status,200);
  assert.equal((await app.request(newFile.url,{headers})).status,404);
});
test('ЕГЭ and ОГЭ have independent variant imports, numbers and group access', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-variant-exams-'));
  const password = crypto.randomUUID();
  setPassword(dir, password);
  let app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const login = await app.request('/login', {method:'POST', body:JSON.stringify({password})});
  const headers = {Cookie:login.headers.get('set-cookie').split(';')[0], 'X-Journal':'1'};
  const write = async (path, body, method='PUT') => {
    const res = await app.request('/api/docs/'+path,{method,headers,body:JSON.stringify(body)});
    assert.equal(res.status,200);
  };
  const docs = async () => (await (await app.request('/api/docs/variants',{headers})).json()).docs;
  const archive = (set, answer) => storedZip([{name:'variant.json',data:new TextEncoder().encode(JSON.stringify({
    title:'Вариант 1',set,part1:[{n:'1',images:['01.png'],answer}]}))},
    {name:'01.png',data:Buffer.from('image')}]);
  const upload = (exam,set,answer) => app.request('/api/variants/import?exam='+exam,{method:'POST',headers,body:archive(set,answer)});
  await write('groups/ege',{name:'ЕГЭ',students:[{id:'pupil',name:'Student'},{id:'both',name:'Both'}]});
  await write('groups/oge',{name:'ОГЭ',students:[{id:'both',name:'Both'}]});
  await write('variants/legacy',{title:'Вариант 1',set:'Collection',groups:['ege'],part1:[{n:'1',answer:'7'}]});
  assert.equal((await upload('oge','Collection','8')).status,200);
  assert.equal((await upload('oge','Second collection','9')).status,200);
  let variants = await docs();
  const oge = variants.find(d=>d.data.exam==='oge' && d.data.set==='Collection');
  const second = variants.find(d=>d.data.exam==='oge' && d.data.set==='Second collection');
  assert.deepEqual([variants.find(d=>d.id==='legacy').data.studentNumber,oge.data.studentNumber,second.data.studentNumber],['1','1','1.2']);
  await write('variants/'+oge.id,{groups:['oge']},'PATCH');
  const reimport = await upload('ege','Collection','10');
  assert.equal(reimport.status,200);
  assert.equal((await reimport.json()).variants[0].id,'legacy');
  assert.equal((await upload('invalid','Collection','11')).status,400);
  variants=await docs();
  assert.equal(variants.length,3);
  assert.equal(variants.find(d=>d.id==='legacy').data.part1[0].answer,'7');
  assert.equal(variants.find(d=>d.id===oge.id).data.part1[0].answer,'8');
  assert.deepEqual(variants.find(d=>d.id===oge.id).data.groups,['oge']);
  for (const [sid, exams] of [['pupil',['ege']],['both',['ege','oge']]]) {
    const token=(await (await app.request('/api/links/'+sid,{method:'POST',headers})).json()).token;
    const payload=(await (await app.request('/api/s/'+token)).json()).variants;
    assert.deepEqual(payload.map(v=>v.exam).sort(),exams);
    assert.ok(payload.every(v=>v.title==='Вариант 1' && !Object.hasOwn(v,'set')));
  }
  await app.stop();
  app=await start(dir);
  variants=await docs();
  assert.deepEqual([variants.find(d=>d.id==='legacy').data.studentNumber,variants.find(d=>d.id===oge.id).data.studentNumber,variants.find(d=>d.id===second.id).data.studentNumber],['1','1','1.2']);
});
test('release can log in, submit, restore files and safely import a teacher export',async t=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'journal-release-'));
  const dir=path.join(temp,'live'), password=crypto.randomUUID();
  setPassword(dir,password);
  let app=await start(dir);
  t.after(async()=>{try{await app.stop();}finally{fs.rmSync(temp,{recursive:true,force:true});}});
  const req=async(url,opts={},code=200)=>{
    const r=await app.request(url,opts);
    assert.equal(r.status,code,'unexpected response for '+url.split('/').slice(0,3).join('/'));
    return r;
  };
  const cookie=r=>r.headers.get('set-cookie').split(';')[0];
  const login=async(pw)=>cookie(await req('/login',{method:'POST',body:JSON.stringify({password:pw})}));
  const headers={'X-Journal':'1',Cookie:await login(password)};
  const put=(url,body)=>req('/api/docs/'+url,{method:'PUT',headers,body:JSON.stringify(body)});
  const group={name:'Class',students:[{id:'one',name:'One'},{id:'two',name:'Two'}]};
  const lesson={groupId:'class',date:'2026-01-15',topic:'Algebra',marks:{},files:[]};
  await put('groups/class',group); await put('lessons/math',lesson);
  const links={};
  for(const sid of ['one','two']){
    const token=(await (await req('/api/links/'+sid,{method:'POST',headers})).json()).token;
    links[sid]={token,headers:{Cookie:cookie(await req('/s/'+token))}};
  }
  const studentPush = async (sid, body, code=200) =>
    (await req('/api/s/'+links[sid].token+'/push', {method:'POST', body:JSON.stringify(body)}, code)).json();
  const manifest = await (await req('/s/'+links.one.token+'/manifest.webmanifest')).json();
  assert.equal(manifest.start_url, '/s/'+links.one.token+'/');
  assert.equal(manifest.scope, manifest.start_url);
  const clientKey = crypto.createECDH('prime256v1');
  clientKey.generateKeys();
  const subscription = {
    endpoint:'https://fcm.googleapis.com/fcm/send/test-only',
    keys:{p256dh:clientKey.getPublicKey().toString('base64url'), auth:crypto.randomBytes(16).toString('base64url')},
  };
  assert.deepEqual((await studentPush('one', {subscription, events:['homework','feedback']})).events, ['homework','feedback']);
  assert.deepEqual((await studentPush('two', {endpoint:subscription.endpoint})).events, []);
  await studentPush('two', {subscription, events:['materials']}, 400);
  await studentPush('two', {subscription:{...subscription, endpoint:'https://example.test/invalid'}, events:['materials']}, 400);
  await studentPush('two', {subscription, events:[]});
  assert.deepEqual((await studentPush('one', {endpoint:subscription.endpoint})).events, ['homework','feedback']);
  await studentPush('one', {subscription, events:[]});
  assert.deepEqual((await studentPush('one', {endpoint:subscription.endpoint})).events, []);
  const bytes=Buffer.from('ordinary lesson attachment');
  const photo=await (await req('/api/s/'+links.one.token+'/upload',{method:'POST',headers:{'Content-Type':'image/png'},body:bytes})).json();
  await req('/api/s/'+links.one.token+'/submit',{method:'POST',body:JSON.stringify({lessonId:'math',files:[photo.id]})});
  const readFile=(sid,id,code=200)=>req('/student-files/'+sid+'/'+id,{headers:links[sid].headers},code);
  const own=await readFile('one',photo.id);
  assert.match(own.headers.get('cache-control'),/no-store/);
  assert.deepEqual(Buffer.from(await own.arrayBuffer()),bytes);
  await readFile('two',photo.id,404);
  await req(photo.url,{},404);
  await req(photo.url,{headers});
  const audio=await (await req('/api/files',{method:'POST',headers:{...headers,'Content-Type':'audio/wav'},body:bytes})).json();
  await put('submissions/math_one',{studentId:'one',lessonId:'math',groupId:'class',files:[photo],fb:{at:1,text:'Good',audio}});
  await readFile('one',audio.id); await readFile('two',audio.id,404);
  const shared=await (await req('/api/files',{method:'POST',headers,body:bytes})).json();
  lesson.files=[shared]; await put('lessons/math',lesson);
  await readFile('two',shared.id);
  const range=await req('/student-files/two/'+shared.id,{headers:{...links.two.headers,Range:'bytes=0-2'}},206);
  assert.equal((await range.arrayBuffer()).byteLength,3);
  await put('catalogs/practice',{groups:['class'],tasks:[{n:'1',materials:[shared],full:[audio]}]});
  await readFile('two',audio.id);
  await put('catalogs/practice',{groups:[],tasks:[]}); await readFile('two',audio.id,404);
  const external=path.join(temp,'external');fs.mkdirSync(external);
  assert.throws(()=>runNightly(dir,external));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'backup-status.json'))).ok,false);
  fs.writeFileSync(path.join(external,'.journal-backup-target'),'');
  const snapshot=runNightly(dir,external);
  const remote=fs.readdirSync(external).find(n=>n.startsWith('journal-nightly-'));
  assert.deepEqual(fs.readFileSync(path.join(external,remote,'files',photo.id)),bytes);
  const restored=path.join(temp,'restored');
  fs.cpSync(snapshot,restored,{recursive:true});
  await app.stop(); app=await start(restored);
  await req('/api/docs/groups',{headers},401);
  headers.Cookie=await login(password);
  assert.deepEqual(Buffer.from(await (await readFile('one',photo.id)).arrayBuffer()),bytes);
  await readFile('one',audio.id); await readFile('two',shared.id);
  assert.equal((await (await req('/api/docs/lessons',{headers})).json()).docs[0].data.topic,'Algebra');
  const makeZip=(data,files=[])=>storedZip([{name:'data.json',data:new TextEncoder().encode(JSON.stringify(data))},...files]);
  const inspect=async(archive,code=200)=>req('/api/import?preview',{method:'POST',headers,body:archive},code);
  await inspect(makeZip({groups:[],files:{}}),400);
  const newData={groups:[{id:'class',data:group}],lessons:[{id:'math',data:{...lesson,topic:'Geometry'}}],
    files:{[shared.id]:{name:'shared',type:'text/plain'}}};
  const zip=makeZip(newData,[{name:'files/'+shared.id,data:new Uint8Array(bytes)}]);
  const preview=await (await inspect(zip)).json();
  assert.equal(preview.previousLessons,1);
  assert.equal((await (await req('/api/docs/lessons',{headers})).json()).docs[0].data.topic,'Algebra');
  await req('/api/import',{method:'POST',headers:{...headers,'X-Import-Confirm':preview.receipt},body:zip});
  const changed=(await (await req('/api/docs/lessons',{headers})).json()).docs[0].data;
  assert.equal(changed.topic,'Geometry'); await readFile('two',changed.files[0].id);
  await req('/api/links/one?new',{method:'POST',headers}); await readFile('one',photo.id,404);
  await put('groups/class',{...group,students:[],archived:group.students}); await readFile('two',changed.files[0].id,404);
  const newPassword=crypto.randomUUID();
  setPassword(restored,newPassword); await req('/api/docs/groups',{headers},401);
  headers.Cookie=await login(newPassword);
  const anotherSession=await login(newPassword);
  await req('/api/logout-all',{method:'POST',headers});
  await req('/api/docs/groups',{headers:{Cookie:anotherSession}},401);
  const configPath=path.join(restored,'config.json'), config=JSON.parse(fs.readFileSync(configPath));
  config.totp='GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';
  fs.writeFileSync(configPath,JSON.stringify(config));
  const challenge=await req('/login',{method:'POST',body:JSON.stringify({password:newPassword})},401);
  assert.equal((await challenge.json()).needsCode,true);
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const h=crypto.createHmac('sha1','12345678901234567890').update(counter).digest();
  const code=String((h.readUInt32BE(h[19]&15)&0x7fffffff)%1000000).padStart(6,'0');
  const secondFactor={method:'POST',body:JSON.stringify({password:newPassword,code})};
  await req('/login',secondFactor); await req('/login',secondFactor,401);
});
