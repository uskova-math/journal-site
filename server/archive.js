'use strict';
const zlib=require('node:zlib');
const invalid = message => Object.assign(new Error(message || 'Архив повреждён.'),{status:400});

function readZip(buf) {
  let end=buf.length-22;
  const min=Math.max(0,buf.length-65557);
  while(end>=min && !(buf.readUInt32LE(end)===0x06054b50 && end+22+buf.readUInt16LE(end+20)===buf.length)) end--;
  if(end<min) throw invalid('Не удалось прочитать ZIP.');
  const count=buf.readUInt16LE(end+10), offset=buf.readUInt32LE(end+16);
  if(buf.readUInt32LE(end+4)!==0 || buf.readUInt16LE(end+8)!==count || offset+buf.readUInt32LE(end+12)!==end)
    throw invalid();
  const entries=new Map(); let p=offset,total=0;
  for(let i=0;i<count;i++) {
    if(p+46>end || buf.readUInt32LE(p)!==0x02014b50) throw invalid();
    const flags=buf.readUInt16LE(p+8), method=buf.readUInt16LE(p+10), crc=buf.readUInt32LE(p+16);
    const packed=buf.readUInt32LE(p+20), size=buf.readUInt32LE(p+24), len=buf.readUInt16LE(p+28);
    const local=buf.readUInt32LE(p+42), next=p+46+len+buf.readUInt16LE(p+30)+buf.readUInt16LE(p+32);
    if(next>end || local+30>offset || buf.readUInt32LE(local)!==0x04034b50) throw invalid();
    const name=buf.toString('utf8',p+46,p+46+len);
    const nameEnd=local+30+buf.readUInt16LE(local+26), start=nameEnd+buf.readUInt16LE(local+28);
    if((flags&1) || ![0,8].includes(method) || buf.readUInt16LE(local+8)!==method ||
       start+packed>offset || buf.toString('utf8',local+30,nameEnd)!==name || entries.has(name)) throw invalid();
    total+=size;
    if(size>64*1024*1024 || total>1024*1024*1024) throw invalid('Слишком большой объём распакованных данных.');
    entries.set(name,{start,packed,size,method,crc}); p=next;
  }
  if(p!==end) throw invalid();
  return {names:[...entries.keys()],read(name){
    const e=entries.get(name); if(!e)return null;
    const raw=buf.subarray(e.start,e.start+e.packed); let out;
    try{out=e.method===0?raw:zlib.inflateRawSync(raw,{maxOutputLength:Math.max(1,e.size)});}
    catch{throw invalid('Не удалось распаковать файл.');}
    if(out.length!==e.size || zlib.crc32(out)!==e.crc) throw invalid('Не совпала контрольная сумма файла.');
    return out;
  }};
}
module.exports={readZip,invalid};
