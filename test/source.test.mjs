import test from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../source.mjs';

const hours = Object.fromEntries(Array.from({length:24}, (_,i)=>[i+1,i===0?'first':'yes']));
const fixture = {today:1704060000,update:'01.01.2024 00:00',data:{1704060000:{'GPV1.2':hours}},note:'a } " b'};
const marker = '<html><script>DisconSchedule.showTableFact = true; DisconSchedule.fact = '+ JSON.stringify(fixture) +';</script></html>';
for (const [status, body, expected] of [
  [200, marker, 'candidate'],
  [200, '<html><iframe src="/_Incapsula_Resource"></iframe></html>', 'incapsula'],
  [200, marker + '<script src="/_Incapsula_Resource"></script>', 'candidate'],
  [200, marker + 'Incapsula incident ID', 'blocked'],
  [200, marker + 'showTableFact = false', 'hidden'],
  [200, marker.replace('first','unexpected'), 'incomplete'],
  [200, '<html>DisconSchedule.fact = {error}</html>', 'invalid_json'],
  [200, '<html><title>Access Denied</title>', 'blocked'],
  [200, '<html>DisconSchedule.preset = {}</html>', 'no_fact'],
  [200, marker.replace('GPV1.2','GPV2.1'), 'no_group_marker'],
  [200, '{}', 'unexpected_content'],
  [302, marker, 'http_error'],
  [403, marker, 'blocked'],
  [429, marker, 'rate_limited'],
  [503, marker, 'http_error'],
]) {
  test(status + ' ' + expected, async () => {
    const calls = [];
    const result = await check(async (url, options) => {
      calls.push([url,options.redirect]);
      return new Response(body + ' PRIVATE', { status, headers: {
        'Content-Type':'text/html; charset=utf-8', 'Set-Cookie':'PRIVATE'
      }});
    });
    assert.deepEqual(calls, [['https://www.dtek-krem.com.ua/ua/shutdowns','manual']]);
    assert.equal(result.outcome, expected);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
  });
}

test('network errors stay private and do not cause retries', async () => {
  let count = 0;
  const result = await check(async () => { count++; throw new Error('PRIVATE'); });
  assert.equal(count,1);
  assert.equal(result.outcome,'network_error');
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});
