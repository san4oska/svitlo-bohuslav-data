import { appendFile } from 'node:fs/promises';
import { check } from './source.mjs';

const result = await check(fetch);
console.log('source_check', JSON.stringify(result));
if (process.env.GITHUB_STEP_SUMMARY) {
  await appendFile(process.env.GITHUB_STEP_SUMMARY,
    '### Source check\n\n```json\n' + JSON.stringify(result, null, 2) + '\n```\n');
}
if (result.outcome !== 'candidate') process.exitCode = 1;
