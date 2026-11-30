/**
 * Core of the BuildDoctor CI integration: find the failed jobs of a workflow run, diagnose their logs,
 * and keep one diagnosis comment up to date on the pull request.
 *
 * Shared by the GitHub Action (action/src/main.mjs) and the GitHub App webhook (app/api/github/webhook).
 * Plain ESM, no dependencies. Network access and the diagnose step are injected, which keeps it testable.
 */

import { buildComment, commentMarker } from './comment.mjs';

const FAILED = new Set(['failure', 'timed_out']);
const REPO_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z /gm;

/** Keeps the end of the log, where the failure is, cut at a line boundary. */
export function trimLog(log, maxChars) {
  if (log.length <= maxChars) return log;
  const tail = log.slice(-maxChars);
  const firstBreak = tail.indexOf('\n');
  const body = firstBreak === -1 || firstBreak > 200 ? tail : tail.slice(firstBreak + 1);
  return `[... earlier output omitted ...]\n${body}`;
}

/**
 * @typedef {{ status: 'posted' | 'updated', commentId: number, url?: string }
 *   | { status: 'skipped', reason: string }
 *   | { status: 'error', reason: string }} CiResult
 */

/**
 * @param {{
 *   event: any,
 *   token: string,
 *   apiBase?: string,
 *   fetchImpl?: typeof fetch,
 *   diagnose: (input: { platform: string, repositoryUrl?: string, gitRef?: string, buildLog: string }) => Promise<any>,
 *   maxLogChars?: number,
 *   log?: (message: string) => void,
 * }} options
 * @returns {Promise<CiResult>}
 */
export async function runCiDiagnosis({
  event,
  token,
  apiBase = 'https://api.github.com',
  fetchImpl = fetch,
  diagnose,
  maxLogChars = 150_000,
  log = () => {},
}) {
  const run = event?.workflow_run;
  const repository = event?.repository;
  if (!run || !repository) return { status: 'skipped', reason: 'event is not a workflow_run' };
  if (!FAILED.has(run.conclusion)) return { status: 'skipped', reason: `run concluded "${run.conclusion}", not a failure` };

  const pullNumber = run.pull_requests?.[0]?.number;
  if (!Number.isInteger(pullNumber)) return { status: 'skipped', reason: 'run is not attached to a pull request' };
  if (!REPO_RE.test(repository.full_name ?? '') || !Number.isInteger(run.id)) {
    return { status: 'skipped', reason: 'event has an unexpected repository or run id' };
  }
  const repo = repository.full_name;

  const gh = async (path, init = {}) => {
    const response = await fetchImpl(`${apiBase}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'BuildDoctor',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) throw new Error(`GitHub ${init.method ?? 'GET'} ${path.split('?')[0]} failed with ${response.status}`);
    return response;
  };

  try {
    // 1. Failed jobs only: passing jobs add noise and cost.
    const jobs = (await (await gh(`/repos/${repo}/actions/runs/${run.id}/jobs?per_page=100`)).json()).jobs ?? [];
    const failedJobs = jobs.filter(job => FAILED.has(job.conclusion));
    if (!failedJobs.length) return { status: 'skipped', reason: 'no failed jobs found in the run' };

    // 2. Their logs, each trimmed to an equal share of the budget.
    const share = Math.floor(maxLogChars / failedJobs.length);
    const sections = [];
    for (const job of failedJobs) {
      const text = (await (await gh(`/repos/${repo}/actions/jobs/${job.id}/logs`)).text()).replace(TIMESTAMP_RE, '');
      sections.push(`=== job: ${job.name} ===\n${trimLog(text, share)}`);
    }
    log(`Collected logs from ${failedJobs.length} failed job(s).`);

    // 3. Diagnose. A private repository is never sent to the diagnose service: the log alone is analyzed.
    const response = await diagnose({
      platform: 'github-actions',
      ...(repository.private ? {} : { repositoryUrl: `https://github.com/${repo}` }),
      gitRef: run.head_sha,
      buildLog: sections.join('\n\n'),
    });

    // 4. One comment per workflow, updated in place on later runs.
    const body = buildComment(response, {
      workflow: run.name,
      url: run.html_url,
      sha: run.head_sha,
      failedJobs: failedJobs.map(job => job.name),
    });
    const marker = commentMarker(run.name);
    const existing = await findOwnComment(gh, repo, pullNumber, marker);
    if (existing) {
      const updated = await (await gh(`/repos/${repo}/issues/comments/${existing.id}`, { method: 'PATCH', body: JSON.stringify({ body }) })).json();
      return { status: 'updated', commentId: existing.id, url: updated.html_url };
    }
    const created = await (await gh(`/repos/${repo}/issues/${pullNumber}/comments`, { method: 'POST', body: JSON.stringify({ body }) })).json();
    return { status: 'posted', commentId: created.id, url: created.html_url };
  } catch (err) {
    // A diagnostic helper must never turn a red build into a second failure.
    return { status: 'error', reason: err instanceof Error ? err.message : String(err) };
  }
}

/** Only comments written by a bot count: a human pasting the marker cannot redirect the update. */
async function findOwnComment(gh, repo, pullNumber, marker) {
  for (let page = 1; page <= 5; page++) {
    const comments = await (await gh(`/repos/${repo}/issues/${pullNumber}/comments?per_page=100&page=${page}`)).json();
    const found = comments.find(c => c.user?.type === 'Bot' && typeof c.body === 'string' && c.body.startsWith(marker));
    if (found) return found;
    if (comments.length < 100) return null;
  }
  return null;
}
