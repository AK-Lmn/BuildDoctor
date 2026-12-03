// @ts-check
/**
 * GitHub Action entry point. Reads the workflow_run event, asks a BuildDoctor server to diagnose the
 * failed jobs, and comments on the pull request. Always exits 0 on diagnosis problems so it never
 * adds a second failure to a red build; only a missing token is a hard error.
 */

import fs from 'node:fs';
import { createHttpDiagnose } from './client.mjs';
import { runCiDiagnosis } from './run.mjs';

/** @param {string} name */
const input = name => (process.env[`INPUT_${name.toUpperCase()}`] ?? '').trim();

const token = input('github-token');
const apiUrl = input('api-url') || 'https://build-doctor.vercel.app';
const apiToken = input('api-token') || undefined;
const maxLogChars = Number(input('max-log-chars')) || 150_000;
const allowAiForPrivate = input('allow-ai-for-private').toLowerCase() === 'true';
const eventPath = process.env.GITHUB_EVENT_PATH;

if (!token) {
  console.log('::error::The github-token input is required.');
  process.exit(1);
}
if (!eventPath || !fs.existsSync(eventPath)) {
  console.log('::error::GITHUB_EVENT_PATH is missing. Run this action from a workflow_run workflow.');
  process.exit(1);
}

const event = JSON.parse(fs.readFileSync(eventPath, 'utf8'));

const result = await runCiDiagnosis({
  event,
  token,
  apiBase: process.env.GITHUB_API_URL || 'https://api.github.com',
  diagnose: createHttpDiagnose({ apiUrl, token: apiToken }),
  maxLogChars,
  allowAiForPrivate,
  log: message => console.log(message),
});

switch (result.status) {
  case 'posted':
  case 'updated':
    console.log(`::notice::BuildDoctor ${result.status} its diagnosis comment${result.url ? `: ${result.url}` : ''}`);
    break;
  case 'skipped':
    console.log(`::notice::BuildDoctor skipped: ${result.reason}`);
    break;
  default:
    console.log(`::warning::BuildDoctor could not post a diagnosis: ${result.reason}`);
}
