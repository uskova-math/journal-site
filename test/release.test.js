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

async function start(dir) {
  const proc=spawn(process.execPath,['--no-warnings',server],{env:{...process.env,PORT:'0',HOST:'127.0.0.1',DATA_DIR:dir},stdio:['ignore','pipe','inherit']});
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
test('public landing, catalog and protected journal are reachable', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'journal-public-'));
  const app = await start(dir);
  t.after(async () => { try { await app.stop(); } finally { fs.rmSync(dir, {recursive:true, force:true}); } });
  const landing = await app.request('/');
  assert.equal(landing.status, 200);
  const html = await landing.text();
  assert.match(html, /href="\/login">Вход для преподавателя/u);
  assert.match(html, /href="\/static\/ege-catalog\/index\.html">ЕГЭ профиль/u);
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
