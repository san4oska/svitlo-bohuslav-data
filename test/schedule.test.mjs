import test from 'node:test';
import assert from 'node:assert/strict';
import { normalize, compare } from '../schedule.mjs';
import { deliver, verify } from '../delivery.mjs';
import { createHmac } from 'node:crypto';
const zone='2026-12-13T10:00:00.000Z';
const hours=Object.fromEntries(Array.from({length:24},(_,i)=>[i+1,'yes']));
const start=Date.parse('2026-12-12T22:00Z')/1000;
const fact=(change={},update='13.12.2026 11:30')=>({today:start,update,
  data:{[start]:{'GPV1.2':{...hours,...change}}}});
test('merge adjacent halves and separate possible outages, no preset substitution',()=>{
  const f=fact({1:'second',2:'first',3:'msecond',4:'mfirst'});
  f.preset={};
  const [a,b]=normalize(f,zone).schedules;
  assert.deepEqual(a.intervals.map(i=>[i.status,(i.endMs-i.startMs)/60000]),
    [['on',30],['off',60],['on',60],['possible',60],['on',1230]]);
  assert.equal(b.availability,'missing');
  f.data[start+86400]={'GPV1.2':hours};
  assert.equal(normalize(f,zone).schedules[1].availability,'available');
});
test('reject partial, missing, unknown, stale, future or malformed schedules',()=>{
  for (const input of [fact({2:undefined}),fact({24:'bad'}),{...fact(),data:{}},
    fact({},'10.12.2026 01:00'),fact({},'13.12.2026 19:00'),fact({},'31.11.2026 01:00')])
    assert.throws(()=>normalize(input,zone));
  const partial=fact();
  partial.data[start+86400]={'GPV1.2':{1:'yes'}};
  assert.throws(()=>normalize(partial,zone));
});
test('stable hash, cancellation, A to B to A, conflict and rollback protection',()=>{
  const a=normalize(fact(),zone);
  const b=normalize(fact({1:'no'},'13.12.2026 11:31'),zone);
  const c=normalize(fact({},'13.12.2026 11:32'),zone);
  assert.equal(compare(a,normalize(fact(),'2026-12-13T10:01:00.000Z')),'unchanged');
  assert.equal(compare(a,b),'publish');
  assert.equal(compare(b,c),'publish');
  assert.equal(a.scheduleHash,c.scheduleHash);
  assert.throws(()=>compare(c,b));
  assert.throws(()=>compare(a,normalize(fact({1:'first'}),zone)));
});
test('Kyiv DST days and midnight rollover',()=>{
  for (const [utc,revision,h] of [['2026-03-28T22:00Z','29.03.2026 00:00',23],['2026-10-24T21:00Z','25.10.2026 00:00',25]]) {
    const today=Date.parse(utc)/1000;
    const f={today,update:revision,data:{[today]:{'GPV1.2':hours}}};
    const day=normalize(f,utc).schedules[0];
    assert.equal(day.intervals[0].endMs,today*1000+h*3600000);
    assert.throws(()=>normalize(f,new Date(day.intervals[0].endMs).toISOString()));
  }
});
test('bounded signed transport, transient errors, no redirect or retry on denial', async()=>{
  const key='x'.repeat(64);
  for (const [statuses,count,ok] of [[[503,429,200],3,true],[[403],1,false],[[409],1,false],[[422],1,false],[[302],1,false],[[500,500,500],3,false]]) {
    const calls=[];
    const send=async (url,opts)=>{
      calls.push(opts);
      return new Response('',{status:statuses[calls.length-1]});
    };
    const attempt=deliver('{}','https://example.org/',key,send,async()=>{});
    if(ok) await attempt; else await assert.rejects(attempt);
    assert.equal(calls.length,count);
    for(const {headers,redirect} of calls){
      assert.equal(redirect,'manual');
      assert.equal(headers['X-Svitlo-Signature'],createHmac('sha256',key).update(headers['X-Svitlo-Time']+'\n{}').digest('hex'));
    }
  }
});

test('verify uses only empty objects and requires authentication before validation',async()=>{
  const key='z'.repeat(64);
  const result=await verify('https://example.org/hook',key,async (url,opts)=>{
    assert.equal(url.pathname,'/hook');
    assert.equal(opts.body,'{}');
    const sig=createHmac('sha256',key).update(opts.headers['X-Svitlo-Time']+'\n{}').digest('hex');
    return new Response(null,{status:sig===opts.headers['X-Svitlo-Signature']?422:401});
  });
  assert.deepEqual(result,{invalidSignature:401,authenticatedEmptyBody:422});
  await assert.rejects(verify('https://example.org/',key,async()=>new Response(null,{status:200})));
});
