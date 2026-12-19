import { createHmac } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export async function deliver(body, endpoint, key, send=fetch, sleep=wait) {
  const url=new URL(endpoint);
  if (url.protocol!=='https:' || !key || key.length<32) throw Error('configuration');
  for (let attempt=0;attempt<3;attempt++) {
    const time=String(Math.floor(Date.now()/1000));
    const signature=createHmac('sha256',key).update(time+'\n'+body).digest('hex');
    let response;
    try {
      response=await send(url,{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(7000),
        headers:{'Content-Type':'application/json','X-Svitlo-Time':time,'X-Svitlo-Signature':signature}});
    } catch { /* Only retry transport errors, rate limiting and server errors. */ }
    if (response?.ok) return;
    const status=response?.status;
    if ([409,422].includes(status)) throw Error('invalid_snapshot');
    if (status && status<500 && status!==429) throw Error('rejected');
    const retry=response?.headers.get('retry-after');
    const seconds=!retry ? 2**attempt : /^\d+$/.test(retry) ? Number(retry) : Math.ceil((Date.parse(retry)-Date.now())/1000);
    if (attempt===2 || !Number.isFinite(seconds) || seconds>15 || seconds<0) break;
    await sleep(seconds*1000);
  }
  throw Error('unavailable');
}

// No schedule, no source fetch. Only an authenticated request should reach schema validation.
export async function verify(endpoint,key,send=fetch) {
  async function status(secret) {
    let code;
    try {
      await deliver('{}',endpoint,secret,async (url,opts)=>{
        const response=await send(url,opts);
        code=response.status;
        return response;
      },async()=>{ throw Error('no_retry'); });
    } catch { /* The empty object must be rejected. */ }
    return code;
  }
  const invalidSignature=await status(key+'-invalid');
  const authenticatedEmptyBody=await status(key);
  if (invalidSignature!==401 || authenticatedEmptyBody!==422) throw Error('verification_failed');
  return {invalidSignature,authenticatedEmptyBody};
}
