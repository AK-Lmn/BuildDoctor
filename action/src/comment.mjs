// @ts-check
/**
 * Builds the pull-request comment from a BuildDoctor diagnosis.
 * Plain ESM with no dependencies: it runs inside the GitHub Action and inside the app's webhook route.
 */

/** Label shown on anything the model wrote that no deterministic rule verified. */
export const AI_LABEL = 'AI-suggested, not verified — check before running.';

const MAX_COMMENT_CHARS = 60_000;
const MAX_FINDING_ROWS = 10;

/**
 * One comment per workflow per pull request: the marker is how a later run finds and updates it.
 * @param {string | undefined} workflow
 */
export const commentMarker = workflow => `<!-- builddoctor:diagnosis workflow=${encodeURIComponent(workflow ?? 'workflow')} -->`;

/**
 * A fence longer than any backtick run inside, so content can never close it early.
 * @param {string} content
 * @param {string} [lang]
 */
function fence(content, lang = '') {
  const longest = Math.max(2, ...(content.match(/`+/g) ?? []).map(run => run.length));
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${lang}\n${content}\n${ticks}`;
}

/**
 * Stops model-written text from @mentioning (and notifying) real accounts or teams.
 * @param {unknown} text
 */
function defuse(text) {
  return String(text ?? '').replace(/@(?=[A-Za-z0-9_])/g, '@​');
}

/** @param {unknown} text */
const oneLine = text => defuse(text).replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();

/** @param {Array<string | undefined>} items */
function unique(items) {
  return [...new Set(items.filter(/** @returns {item is string} */ item => Boolean(item)))];
}

/** @typedef {import('../../lib/types').SuggestedPatch} Patch */
/** @typedef {import('../../lib/types').DiagnoseResponse} DiagnoseResponse */

/** @param {DiagnoseResponse['report']} report */
function rulePatches(report) {
  return (report.suggestedPatches ?? []).filter(p => p.source === 'rule');
}

/** @param {DiagnoseResponse['report']} report */
function aiPatches(report) {
  return (report.suggestedPatches ?? []).filter(p => p.source === 'ai');
}

/**
 * Renders a model-written before/after pair as diff lines. Only real lines get a marker.
 * @param {Patch} patch
 */
function beforeAfterDiff(patch) {
  /** @param {string | undefined} text */
  const lines = text => String(text ?? '').split('\n');
  return [
    ...(patch.before ? lines(patch.before).map(l => `- ${l}`) : []),
    ...lines(patch.after).map(l => `+ ${l}`),
  ].join('\n');
}

/**
 * @param {Patch[]} patches
 * @param {number} maxDiffChars
 * @param {boolean} [open] show the diff expanded: the verified fix should not hide behind a click
 */
function patchesSection(patches, maxDiffChars, open = false) {
  if (!patches.length) return '';
  const parts = patches.map(patch => {
    const diff = patch.diff ?? beforeAfterDiff(patch);
    const clipped = diff.length > maxDiffChars ? `${diff.slice(0, maxDiffChars)}\n… diff truncated` : diff;
    return `**\`${patch.file}\`** — ${oneLine(patch.rationale)}\n${fence(clipped, 'diff')}`;
  });
  return [
    `<details${open ? ' open' : ''}>\n<summary>Patches (${patches.length})</summary>\n`,
    parts.join('\n\n'),
    patches.some(p => p.op === 'delete') ? '\nDeletions are covered by the commands below.\n</details>' : '\n</details>',
  ].join('\n');
}

/**
 * @param {DiagnoseResponse} response
 * @param {{ workflow: string; url: string; sha: string; failedJobs?: string[] }} run
 */
export function buildComment(response, run) {
  const { report, deterministicFindings: findings = [] } = response;
  const sha7 = String(run.sha ?? '').slice(0, 7);

  // Commands that finish the fix, and commands that only check it. They are shown in that order, and never mixed.
  const fixCommands = unique(findings.flatMap(f => f.commands ?? []));
  const checkCommands = unique(findings.flatMap(f => f.checkCommands ?? [])).filter(c => !fixCommands.includes(c));
  const verifiedCommands = [...fixCommands, ...checkCommands];
  const aiCommands = report.usedAI
    ? unique((report.repairPlan ?? []).flatMap(step => step.commands ?? [])).filter(c => !verifiedCommands.includes(c))
    : [];
  const ruleDiffs = rulePatches(report);
  const aiDiffs = aiPatches(report);

  const header = [
    commentMarker(run.workflow),
    '## BuildDoctor diagnosis',
    '',
    `[${defuse(run.workflow)}](${run.url}) failed on \`${sha7}\`${run.failedJobs?.length ? ` (${run.failedJobs.map(defuse).join(', ')})` : ''}.`,
    '',
  ];

  const footer = [
    '',
    '---',
    `<sub>Static analysis only: no code was executed. Treat every fix as advice and review it first.${response.contextHash ? ` Config hash \`${response.contextHash.slice(0, 8)}\`.` : ''}</sub>`,
  ];

  if (report.status === 'insufficient-evidence') {
    return [
      ...header,
      'BuildDoctor could not identify the cause from this log. Nothing here is a guess at a fix.',
      '',
      ...(report.unresolvedQuestions ?? []).slice(0, 3).map(q => `- ${defuse(q)}`),
      ...footer,
    ].join('\n');
  }

  const pd = report.primaryDiagnosis;
  /** @param {number} maxDiffChars */
  const assemble = maxDiffChars => {
    /** @type {string[]} */
    const out = [...header];
    out.push(`**${defuse(pd.title)}** (${pd.severity}, ${pd.confidence} confidence)`, '', defuse(pd.summary), '');
    // A verified patch says exactly what to do, so the rule's hedged generic advice would only repeat it less well.
    if (pd.whyItFails && pd.whyItFails !== pd.summary && ruleDiffs.length === 0) out.push(defuse(pd.whyItFails), '');

    const hasFix = ruleDiffs.length > 0 || fixCommands.length > 0;
    if (hasFix || checkCommands.length > 0) {
      out.push(hasFix ? '### Fix it' : '### Check it');
      if (ruleDiffs.length > 0) out.push('Apply the patch:', '', patchesSection(ruleDiffs, maxDiffChars, true), '');
      if (fixCommands.length > 0) {
        out.push(ruleDiffs.length > 0 ? 'Then run from the repository root:' : 'Run from the repository root:', '', fence(fixCommands.join('\n'), 'bash'), '');
      }
      if (checkCommands.length > 0) {
        out.push(hasFix ? 'Then check it:' : 'Run from the repository root:', '', fence(checkCommands.join('\n'), 'bash'), '');
      }
    }

    if (findings.length) {
      out.push('### What BuildDoctor found', '', '| Severity | Issue | Rule |', '| --- | --- | --- |');
      for (const f of findings.slice(0, MAX_FINDING_ROWS)) {
        out.push(`| ${f.severity} | ${oneLine(f.title)} | \`${f.ruleId ?? f.category}\` |`);
      }
      out.push('');
    }

    if (aiCommands.length || aiDiffs.length) {
      out.push('### AI suggestions', `> **${AI_LABEL}**`, '');
      if (aiCommands.length) out.push(fence(aiCommands.join('\n'), 'bash'), '');
      const aiSection = patchesSection(aiDiffs, maxDiffChars);
      if (aiSection) out.push(aiSection, '');
    }
    return [...out, ...footer].join('\n');
  };

  // Shrink diffs until the comment fits; GitHub rejects bodies over 65,536 characters.
  let body = assemble(Infinity);
  for (const limit of [4000, 1500, 500, 0]) {
    if (body.length <= MAX_COMMENT_CHARS) break;
    body = assemble(limit);
  }
  return body.length > MAX_COMMENT_CHARS ? `${body.slice(0, MAX_COMMENT_CHARS - 40)}\n… comment truncated` : body;
}
