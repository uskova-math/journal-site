'use strict';
const crypto = require('node:crypto');
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function newSecret() {
  const bytes = crypto.randomBytes(20);
  let bits=0, value=0, out='';
  for (const byte of bytes) {
    value=(value<<8)|byte; bits+=8;
    while(bits>=5) { bits-=5; out+=alphabet[(value>>>bits)&31]; }
  }
  return out;
}
function matchingStep(secret, input, now=Date.now()) {
  if (typeof input!=='string' || !/^\d{6}$/.test(input) || !/^[A-Z2-7]{32}$/.test(secret)) return null;
  let bits=0, value=0; const bytes=[];
  for(const char of secret) {
    value=(value<<5)|alphabet.indexOf(char); bits+=5;
    if(bits>=8) { bits-=8; bytes.push((value>>>bits)&255); }
  }
  const key=Buffer.from(bytes), step=Math.floor(now/30000);
  for(const counter of [step,step-1,step+1]) {
    const buf=Buffer.alloc(8); buf.writeBigUInt64BE(BigInt(counter));
    const hash=crypto.createHmac('sha1',key).update(buf).digest(), i=hash[hash.length-1]&15;
    const code=String((hash.readUInt32BE(i)&0x7fffffff)%1000000).padStart(6,'0');
    if(crypto.timingSafeEqual(Buffer.from(code),Buffer.from(input))) return counter;
  }
  return null;
}
module.exports={newSecret,matchingStep};
