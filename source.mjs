// Adapted from scripts/parse_fact.js, outage-data-ua @ c057770cfa63e4edcf04bc9d94195fb25de3ebbd
// Copyright (c) 2025 Alexander Tartmin, MIT. See LICENSE.outage-data-ua.
function extractAttention(html) {
  const idx = html.indexOf('class="m-attention__text"');
  if (idx === -1) return null;
  if (html.indexOf('class="m-attention__text"',idx+1)!==-1) return null;
  const start = html.indexOf('>', idx) + 1;
  // Find the matching </div>, counting nested divs
  const divRe = /<\/?div\b[^>]*>/gi;
  divRe.lastIndex = start;
  let depth = 1;
  let end = -1;
  let m;
  while ((m = divRe.exec(html))) {
    depth += m[0][1] === '/' ? -1 : 1;
    if (depth === 0) { end = m.index; break; }
  }
  if (end === -1) return null;
  if (end-start>8192 || /<(?:script|style|template)\b/i.test(html.slice(start,end))) return null;
  const text = html.slice(start, end)
    .replace(/<br\s*\/?>|<\/p>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .split('\n')
    .map(line => line.replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
  return text && Buffer.byteLength(text)<=2048 && /екстрен/iu.test(text) ? text : null;
}

const url = 'https://www.dtek-krem.com.ua/ua/shutdowns';
const maxBytes = 4 * 1024 * 1024;

// Inspect only inline JSON. Never evaluate scripts or save response data.
function inspect(text, parsed) {
  const evidence = {
    resource: /_Incapsula_Resource/i.test(text),
    denied: /Incapsula incident ID|Request unsuccessful\. Incapsula|\/cdn-cgi\/challenge-platform\/|<title>\s*(?:Access denied|Just a moment|CAPTCHA)/i.test(text),
    embedded: false,
    validObject: false,
    revision: null,
    today: null,
    hours: 0,
    validHours: 0,
    nextDayHours: 0,
    visibilityFlags: /\bshowTableFact["']?\s*[:=]\s*true\b/i.test(text),
    scheduleFlag: /\bshowTableSchedule["']?\s*[:=]\s*true\b/i.test(text),
    hidden: /(?:showTableFact|showTableSchedule)["']?\s*[:=]\s*false\b/i.test(text),
  };
  const start = /\bDisconSchedule\.fact\s*=\s*(?=\{)/g;
  if (!start.test(text)) return evidence;
  evidence.embedded = true;
  if (/\bDisconSchedule\.fact\s*=(?!=)/.test(text.slice(start.lastIndex))) return evidence;
  let depth = 0, quoted = false;
  for (let i = start.lastIndex; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === '\\') { i++; continue; }
    if (ch === '"') quoted = !quoted;
    if (quoted) continue;
    if (ch === '{') depth++;
    if (ch !== '}' || --depth !== 0) continue;
    let fact;
    try { fact = JSON.parse(text.slice(start.lastIndex, i + 1)); }
    catch { break; }
    if (!fact || Array.isArray(fact) || typeof fact!=="object") break;
    parsed.fact = fact;
    evidence.validObject = true;
    if (typeof fact.update === 'string' && /^\d{2}\.\d{2}\.\d{4} \d{2}:\d{2}$/.test(fact.update)) evidence.revision = fact.update;
    if (Number.isSafeInteger(fact.today) && fact.today > 0 && fact.today < 1e10) {
      evidence.today = fact.today;
      for (const key of Object.keys(fact.data ?? {})) {
        const delta = Number(key) - fact.today;
        if ([82800,86400,90000].includes(delta)) {
          evidence.nextDayHours = Object.keys(fact.data[key]?.['GPV1.2'] ?? {}).length;
        }
      }
      const hours = fact.data?.[fact.today]?.['GPV1.2'];
      if (hours && typeof hours === 'object' && !Array.isArray(hours)) {
        evidence.hours = Object.keys(hours).length;
        for (let h = 1; h <= 24; h++) {
          if (['yes','no','first','second','maybe','mfirst','msecond'].includes(hours[h])) evidence.validHours++;
        }
      }
    }
    break;
  }
  return evidence;
}

function classify(status, html, text, info) {
  if (status === 429) return 'rate_limited';
  if ([401, 403, 451].includes(status) || info.denied) return 'blocked';
  if (status !== 200) return 'http_error';
  if (!html || !/<html\b/i.test(text)) return 'unexpected_content';
  if (!info.embedded) return info.resource ? 'incapsula' : 'no_fact';
  if (!info.validObject) return 'invalid_json';
  if (info.hidden) return 'hidden';
  if (!info.visibilityFlags) return 'unknown_visibility';
  if (!info.hours) return 'no_group_marker';
  if (!info.revision || info.validHours !== 24 || info.hours !== 24) return 'incomplete';
  return 'candidate';
}

// Only allowlisted diagnostics. No raw HTML, headers or exceptions.
export async function check(fetcher, parsed = {}, timeoutMs = 12000) {
  const start = performance.now();
  const signal = AbortSignal.timeout(timeoutMs);
  const result = { checkedAt: new Date().toISOString() };
  try {
    const response = await fetcher(url, {
      redirect: 'manual', signal,
      headers: { 'User-Agent': 'svitlo-bohuslav-data/2.5 (+https://github.com/san4oska/svitlo-bohuslav-data)' },
    });
    result.status = response.status;
    result.html = /^text\/html\b/i.test(response.headers.get('content-type') ?? '');
    if(response.status!==200 || !result.html){
      await response.body?.cancel();
      return {...result,outcome:classify(response.status,result.html,'',{})};
    }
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
    const text = new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
    result.fetchedAt = new Date().toISOString();
    result.evidence = inspect(text, parsed);
    result.outcome = classify(result.status, result.html, text, result.evidence);
    if(result.outcome==='candidate')parsed.attention=extractAttention(text);
    else delete parsed.fact;
    result.inspectionMs = +(performance.now() - received).toFixed(2);
    return result;
  } catch {
    return { ...result, outcome: signal.aborted ? 'timeout' : 'network_error' };
  }
}
