const url = 'https://www.dtek-krem.com.ua/ua/shutdowns';
const maxBytes = 4 * 1024 * 1024;

function classify(status, html, text) {
  if (status === 429) return 'rate_limited';
  if (/_Incapsula_Resource|Incapsula incident ID/i.test(text)) return 'incapsula';
  if ([401, 403, 451].includes(status) || /\/cdn-cgi\/challenge-platform\/|<title>\s*(?:Access denied|Just a moment|CAPTCHA)/i.test(text)) return 'blocked';
  if (status !== 200) return 'http_error';
  if (!html || !/<html\b/i.test(text)) return 'unexpected_content';
  if (!/\bDisconSchedule\.fact\s*=\s*\{/.test(text)) return 'no_fact';
  if (!/["']GPV1\.2["']\s*:/.test(text)) return 'no_group_marker';
  return 'candidate';
}

// Return only fixed labels and numbers. No response text, headers or exceptions.
export async function check(fetcher) {
  const start = performance.now();
  const signal = AbortSignal.timeout(15000);
  const result = { checkedAt: new Date().toISOString() };
  try {
    const response = await fetcher(url, {
      redirect: 'manual', signal,
      headers: { 'User-Agent': 'svitlo-bohuslav-data/0.1 (+https://github.com/san4oska/svitlo-bohuslav-data)' },
    });
    result.status = response.status;
    result.html = /^text\/html\b/i.test(response.headers.get('content-type') ?? '');
    result.bytes = 0;
    const chunks = [];
    if (response.body) {
      for await (const chunk of response.body) {
        result.bytes += chunk.length;
        if (result.bytes > maxBytes) return { ...result, outcome: 'too_large' };
        chunks.push(chunk);
      }
    }
    const received = performance.now();
    result.httpMs = Math.round(received - start);
    result.outcome = classify(result.status, result.html, Buffer.concat(chunks).toString('utf8'));
    result.inspectionMs = +(performance.now() - received).toFixed(2);
    return result;
  } catch {
    return { ...result, outcome: signal.aborted ? 'timeout' : 'network_error' };
  }
}
