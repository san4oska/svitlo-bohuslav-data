import test from 'node:test';
import assert from 'node:assert/strict';
import { check } from '../source.mjs';

const marker = '<html><script>DisconSchedule.fact = {"GPV1.2":{}}</script></html>';
for (const [status, body, expected] of [
  [200, marker, 'candidate'],
  [200, marker + '<iframe src="/_Incapsula_Resource">', 'incapsula'],
  [200, '<html><title>Access Denied</title>', 'blocked'],
  [200, '<html>DisconSchedule.preset = {}</html>', 'no_fact'],
  [200, marker.replace('1.2','2.1'), 'no_group_marker'],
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
      return new Response(body + 'PRIVATE', { status, headers: {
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
