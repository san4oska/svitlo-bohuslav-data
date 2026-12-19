import { createHash } from 'node:crypto';

const timezone = 'Europe/Kyiv';
const hour = 3600000;
const group = 'GPV1.2';
const clock = new Intl.DateTimeFormat('sv-SE', {timeZone:timezone,
  year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const wall = ms => clock.format(ms).replace(' ', 'T');
const pair = new Map(Object.entries({
  yes:'++', no:'--', first:'-+', second:'+-', maybe:'??', mfirst:'?+', msecond:'+?',
}));
const status = {'+':'on', '-':'off', '?':'possible'};

function day(data, start) {
  const date = wall(start).slice(0,10);
  const hours = data[start/1000]?.[group];
  if (hours === undefined) {
    if (data[start/1000] !== undefined) throw Error('incomplete_day');
    return {date,availability:'missing',intervals:[]};
  }
  if (!hours || typeof hours !== 'object' || Array.isArray(hours) ||
      Object.keys(hours).length !== 24) throw Error('incomplete_day');
  const slots = [];
  for (let h=1;h<=24;h++) {
    if (!pair.has(hours[h])) throw Error('unknown_hour');
    slots.push(...pair.get(hours[h]));
  }
  const intervals = [];
  // Advance along real instants. A Kyiv day can contain 46, 48 or 50 half-hours.
  for (let t=start;t<=start+25*hour;t+=hour/2) {
    const local=wall(t);
    if (!local.startsWith(date)) break;
    const index=Number(local.slice(11,13))*2 + Number(local.slice(14))/30;
    const state=status[slots[index]];
    const last=intervals.at(-1);
    if (last?.status===state) last.endMs=t+hour/2;
    else intervals.push({startMs:t,endMs:t+hour/2,status:state});
  }
  return {date,availability:'available',intervals};
}

export function normalize(fact, fetchedAt) {
  const now=Date.parse(fetchedAt);
  const start=fact?.today*1000;
  if (!Number.isSafeInteger(fact?.today) || !Number.isFinite(now) ||
      start%60000!==0 || wall(start)!==wall(now).slice(0,10)+'T00:00' || !fact.data || Array.isArray(fact.data))
    throw Error('wrong_date');
  const parts=/^(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d)$/.exec(fact.update);
  if (!parts) throw Error('bad_revision');
  const sourceUpdatedAt=parts[3]+'-'+parts[2]+'-'+parts[1]+'T'+parts[4];
  const possible=[2,3].map(offset=>Date.parse(sourceUpdatedAt+'Z')-offset*hour)
    .filter(ms=>Number.isFinite(ms) && wall(ms)===sourceUpdatedAt);
  if (possible.length!==1 || possible[0]>now+300000 || now-possible[0]>36*hour)
    throw Error('stale_or_ambiguous_revision');
  const allowed=new Set([start/1000,...[23,24,25].map(h=>(start+h*hour)/1000)]);
  if(Object.keys(fact.data).some(k=>!allowed.has(Number(k)) || String(Number(k))!==k)) throw Error('unexpected_date');
  const today=day(fact.data,start);
  if (today.availability!=='available') throw Error('missing_today');
  const tomorrow=day(fact.data,today.intervals.at(-1).endMs);
  if(Object.keys(fact.data).length!==(tomorrow.availability==='available'?2:1))throw Error('unexpected_date');
  const schedules=[today,tomorrow];
  const scheduleHash=createHash('sha256').update(JSON.stringify(schedules)).digest('hex');
  return {schemaVersion:1,operator:'dtek-krem',region:'kyiv-region',group,timezone,
    sourceUpdatedAt,fetchedAt,scheduleHash,schedules};
}

export function compare(previous, next) {
  if (!previous) return 'publish';
  if (next.sourceUpdatedAt<previous.sourceUpdatedAt || next.fetchedAt<previous.fetchedAt) throw Error('older');
  if (next.sourceUpdatedAt===previous.sourceUpdatedAt) {
    if (next.scheduleHash===previous.scheduleHash) return 'unchanged';
    if (next.schedules[0].date===previous.schedules[0].date) throw Error('conflict');
    if (previous.schedules[1].availability==='available' &&
        JSON.stringify(previous.schedules[1])!==JSON.stringify(next.schedules[0])) throw Error('conflict');
  }
  return 'publish';
}
