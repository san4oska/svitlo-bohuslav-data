import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { check } from './source.mjs';
import { normalize, compare } from './schedule.mjs';
import { deliver, verify } from './delivery.mjs';

async function report(row) {
  console.log(JSON.stringify(row));
  if (process.env.GITHUB_STEP_SUMMARY)
    await appendFile(process.env.GITHUB_STEP_SUMMARY, '\n```json\n'+JSON.stringify(row,null,2)+'\n```\n');
}

async function run() {
  const file='data/gpv1.2.json';
  const previous=await readFile(file,'utf8').catch(e=>{ if (e.code!=='ENOENT') throw e; });
  if (process.argv[2]==='verify') {
    const result=await verify(process.env.SHADOW_URL,process.env.SHADOW_HMAC_KEY);
    await report(result);
    return;
  }
  if (!['retry','check'].includes(process.argv[2])) throw Error('bad_mode');
  const retry=process.argv[2]==='retry';
  let body,action,diagnostics,wire;
  if (retry) {
    if (!previous) throw Error('no_backup');
    body=previous.trimEnd();
    action='retry';
  } else {
    if(process.env.DTEK_ACCESS_CONFIRMED!=='true')throw Error('access_not_confirmed');
    const parsed={};
    const result=await check(fetch,parsed);
    if (result.outcome!=='candidate') {
      await report({status:result.status,outcome:result.outcome});
      throw Error('no_confirmed_fact');
    }
    const start=performance.now();
    const next=normalize(parsed.fact,result.fetchedAt);
    const old=previous && JSON.parse(previous);
    action=compare(old,next);
    if(old && old.schedules[0].date===next.schedules[0].date && old.schedules[1].availability==='available' && next.schedules[1].availability==='missing')action='keep_backup';
    body=JSON.stringify(next);
    // Send the notice only over the authenticated connection. Never serialize it in the public backup.
    wire=parsed.attention?JSON.stringify({...next,attention:parsed.attention}):body;
    diagnostics={action,bytes:result.bytes,httpMs:result.httpMs,inspectionMs:result.inspectionMs,normalizeMs:+(performance.now()-start).toFixed(2),
      revision:next.sourceUpdatedAt,availability:next.schedules.map(d=>d.availability)};
  }
  const started=performance.now();
  let delivered=false;
  try {
    await deliver(wire??body,process.env.SHADOW_URL,process.env.SHADOW_HMAC_KEY);
    delivered=true;
  } catch (error) {
    if (error.message==='invalid_snapshot') throw error;
    process.exitCode=1;
  }
  const deliveryMs=Math.round(performance.now()-started);
  // Preserve a valid revision even during a temporary delivery failure.
  if (action==='publish') {
    await writeFile(file,body+'\n');
    await appendFile(process.env.GITHUB_OUTPUT,'publish=true\n');
  }
  await report({...diagnostics,delivered,deliveryMs});
}

run().catch(()=>{ console.error('Source or validation error. Backup preserved.'); process.exitCode=1; });
