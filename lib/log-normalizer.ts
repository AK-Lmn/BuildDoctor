/**
 * Build-log normalization pipeline.
 */

import { LIMITS } from './config';
import { redactSecrets } from './redact';
import type {
  NormalizedLog,
  LogSection,
  DiagnosticSignal,
  DiagnosticCategory,
} from './types';

// ── ANSI stripping ────────────────────────────────────────────────────────────

const ANSI_RE = /\x1b\[[0-9;]*[mGKFHJlh]|\x1b[()][AB012]|\x1b[>=]|\x07|\x08|\r(?!\n)/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, '');
}

// ── Platform prefix / timestamp stripping ────────────────────────────────────


// ── Diagnostic signal patterns ────────────────────────────────────────────────

interface SignalPattern {
  re: RegExp;
  category: DiagnosticCategory;
}

const SIGNAL_PATTERNS: SignalPattern[] = [
  // The first matching pattern wins for a line, so specific tools come before generic words.
  { re: /npm (?:ERR!|error) Missing script|ERR_PNPM_NO_SCRIPT|error Command "[^"]+" not found/i, category: 'BUILD_SCRIPT_MISSING' },
  { re: /ERR_PNPM_OUTDATED_LOCKFILE|ERR_PNPM_LOCKFILE_CONFIG_MISMATCH|`npm ci` can only install packages when|(?:package-lock\.json|npm-shrinkwrap\.json).*(?:out of sync|not in sync)|lockfile.*(?:not up to date|needs to be updated)|yarn\.lock.*(?:needs to be updated|would be modified)/i, category: 'LOCKFILE_CONFLICT' },
  { re: /\bERESOLVE\b|conflicting peer dependency|Could not resolve dependency:|npm (?:ERR!|error) (?:Found:|peer \S+@)/i, category: 'PEER_DEPENDENCY_CONFLICT' },
  { re: /Module not found:|Can't resolve '|Cannot find module ['"]|ERR_MODULE_NOT_FOUND|code: 'MODULE_NOT_FOUND'|Could not resolve ['"][^'"]+['"] from|Rollup failed to resolve import|Failed to resolve import/i, category: 'MODULE_NOT_FOUND' },
  { re: /\bENOENT\b.*no such file or directory|enoent Could not read/i, category: 'FILE_NOT_FOUND' },
  { re: /\b(?:ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ESOCKETTIMEDOUT)\b|network (?:aborted|timeout)|getaddrinfo/i, category: 'NETWORK_OR_REGISTRY_FAILURE' },
  { re: /\berror TS\d{4}:|Type error: /, category: 'TYPESCRIPT_ERROR' },
  { re: /✖ \d+ problems? \(\d+ errors?|Error: ESLint|ESLint: .*(?:error|problem)|eslint .*exited with/i, category: 'ESLINT_ERROR' },
  { re: /JavaScript heap out of memory|FATAL ERROR: .*(?:Allocation failed|heap)|exited with code 137|OOMKilled/i, category: 'OUT_OF_MEMORY' },
  { re: /FUNCTION_INVOCATION_TIMEOUT|Task timed out after [\d.]+ seconds|Function execution timed out/i, category: 'VERCEL_FUNCTION_TIMEOUT' },
  { re: /FUNCTION_PAYLOAD_TOO_LARGE/i, category: 'VERCEL_PAYLOAD_LIMIT' },
  { re: /\bEACCES\b|\bEPERM\b|permission denied/i, category: 'PERMISSION_ERROR' },
  { re: /The engine "node" is incompatible|Unsupported engine|requires Node(?:\.js)?\b.{0,20}[>=^~\d]|You are using Node\.js \d+|Node(?:\.js)? v?\d+(?:\.\d+)* is not supported/i, category: 'NODE_VERSION_MISMATCH' },
  { re: /process\.env\.\w+ is undefined|(?:Missing|Invalid) (?:required )?environment variable|environment variable\b.*\b(?:is )?(?:not set|not defined|missing|required)\b/i, category: 'MISSING_ENVIRONMENT_VARIABLE' },
  { re: /getStaticProps.*(?:pages router|export)|output: ['"]export['"]|\bnext export\b/i, category: 'NEXT_STATIC_EXPORT_ERROR' },
  { re: /You're importing a component that needs|only works in a Client Component|Server Component.*Client Component|Client Component.*Server Component/i, category: 'NEXT_SERVER_CLIENT_BOUNDARY' },
  { re: /Hydration failed|hydration (?:error|mismatch)|Text content does not match server-rendered HTML|Text content did not match\. Server:/i, category: 'HYDRATION_WARNING' },
  { re: /(?:Invalid|Unrecognized|Unknown)\b.*next\.config|next\.config\.\w+.*(?:error|invalid|failed)/i, category: 'NEXT_CONFIG_ERROR' },
  { re: /failed to load config from .*vite\.config|vite\.config\.\w+.*(?:error|failed)/i, category: 'VITE_CONFIG_ERROR' },
  { re: /rate limit(?:ed)?\b|too many requests|HTTP(?:\/\d)? 429|status code 429/i, category: 'RATE_LIMIT' },
  { re: /ELIFECYCLE|Lifecycle script .* failed|Command failed with exit code|ERR_PNPM_RECURSIVE_RUN_FIRST_FAIL|error Command failed/i, category: 'INVALID_PACKAGE_SCRIPT' },
  { re: /(?:npm|pnpm|yarn) warn(?:ing)?\b.*deprecated|WARN\s+deprecated/i, category: 'DEPRECATED_PACKAGE' },
];

// ── Section detection ─────────────────────────────────────────────────────────

function detectSectionKind(lines: string[]): LogSection['kind'] {
  const text = lines.join('\n').toLowerCase();

  if (/^\s*[>$]\s+\S+/.test(lines[0] ?? '')) return 'command';
  if (/error|failed|failure|fatal|exception/i.test(text)) {
    if (/^\s+at\s+\S+/.test(lines[1] ?? '') || /stack trace/i.test(text)) return 'stack';
    return 'error';
  }
  if (/warn(?:ing)?/i.test(text)) return 'warning';
  if (/^done|complete|success|finished/i.test(text)) return 'summary';
  return 'unknown';
}

// ── Main normalize function ───────────────────────────────────────────────────

export function normalizeBuildLog(rawLog: string): NormalizedLog {
  // 1. Normalize line endings
  const normalized = rawLog.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const originalLines = normalized.split('\n');
  const originalLineCount = originalLines.length;

  // 2. Strip ANSI codes
  const ansiStripped = originalLines.map(l => stripAnsi(l));

  // 3. Redact secrets
  const { redacted: redactedText, count: redactedCount } = redactSecrets(ansiStripped.join('\n'));
  const redactedLines = redactedText.split('\n');

  // 4. Cap excessively long lines
  const cappedLines = redactedLines.map(line =>
    line.length > LIMITS.LOG_LINE_MAX_CHARS
      ? line.slice(0, LIMITS.LOG_LINE_MAX_CHARS) + ` …[line truncated at ${LIMITS.LOG_LINE_MAX_CHARS} chars]`
      : line
  );

  // 5. Collapse excessive blank lines (max 2 consecutive)
  const collapsedLines: string[] = [];
  let blankRun = 0;
  for (const line of cappedLines) {
    if (line.trim() === '') {
      blankRun++;
      if (blankRun <= 2) collapsedLines.push(line);
    } else {
      blankRun = 0;
      collapsedLines.push(line);
    }
  }

  // 6. Detect signals
  const matchedSignals: DiagnosticSignal[] = [];
  for (let i = 0; i < collapsedLines.length; i++) {
    const line = collapsedLines[i];
    for (const { re, category } of SIGNAL_PATTERNS) {
      if (re.test(line)) {
        matchedSignals.push({
          pattern: re.source,
          lineNumber: i + 1,
          excerpt: line.trim().slice(0, 300),
          category,
        });
        break; // one signal per line
      }
    }
  }

  // 7. Truncation with preservation
  let wasTruncated = false;
  let omittedLineCount: number | undefined;
  let finalLines = collapsedLines;

  let totalCollapsedChars = 0;
  for (let i = 0; i < collapsedLines.length; i++) {
    totalCollapsedChars += collapsedLines[i].length + (i > 0 ? 1 : 0);
  }

  if (totalCollapsedChars > LIMITS.BUILD_LOG_MAX_CHARS) {
    wasTruncated = true;
    // Preserve first 40% and last 40% by char count
    const targetChars = LIMITS.BUILD_LOG_MAX_CHARS;
    const halfChars = Math.floor(targetChars * 0.4);

    const startLines: string[] = [];
    let startChars = 0;
    for (const line of collapsedLines) {
      if (startChars + line.length > halfChars) break;
      startLines.push(line);
      startChars += line.length + 1;
    }

    const endLines: string[] = [];
    let endChars = 0;
    for (let i = collapsedLines.length - 1; i >= 0; i--) {
      const line = collapsedLines[i];
      if (endChars + line.length > halfChars) break;
      endLines.unshift(line);
      endChars += line.length + 1;
    }

    omittedLineCount = collapsedLines.length - startLines.length - endLines.length;
    const omitMsg = `[... ${omittedLineCount} lines omitted — beginning and final error region preserved ...]`;
    finalLines = [...startLines, omitMsg, ...endLines];
  }

  // 8. Build sections
  const sections: LogSection[] = [];
  let sectionBuffer: string[] = [];
  let sectionStart = 0;
  let sectionId = 0;

  function flushSection(endLine: number) {
    if (sectionBuffer.length === 0) return;
    const kind = detectSectionKind(sectionBuffer);
    sections.push({
      id: `s${sectionId++}`,
      startLine: sectionStart,
      endLine,
      kind,
      text: sectionBuffer.join('\n'),
    });
    sectionBuffer = [];
  }

  for (let i = 0; i < finalLines.length; i++) {
    const line = finalLines[i];
    const isCommand = /^\s*[>$✓✗]\s+\S+/.test(line);
    const isError = /\b(?:error|failed|failure|fatal|exception|panic)\b/i.test(line);

    if ((isCommand || isError) && sectionBuffer.length > 10) {
      flushSection(i);
      sectionStart = i;
    }

    sectionBuffer.push(line);
  }
  flushSection(finalLines.length);

  return {
    originalLineCount,
    normalizedLineCount: finalLines.length,
    wasTruncated,
    omittedLineCount,
    sections,
    matchedSignals,
    redactedCount,
  };
}

/**
 * Extract a representative excerpt for AI prompting.
 * Prioritizes error sections and matched signals.
 */
export function extractLogExcerpt(log: NormalizedLog, maxChars: number): string {
  const errorSections = log.sections.filter(s => s.kind === 'error' || s.kind === 'stack');
  const lines = errorSections.map(s => s.text).join('\n\n');

  if (lines.length <= maxChars) {
    // Include some context from the end of other sections
    const allText = log.sections.map(s => s.text).join('\n\n');
    return allText.slice(0, maxChars);
  }

  return lines.slice(0, maxChars);
}
