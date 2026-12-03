/**
 * Just enough semver to compare a Node major version with an `engines.node` range or an .nvmrc value.
 * It works on majors only and is deliberately lenient: when a comparison could be true for some minor
 * version it counts as satisfied, and anything it cannot parse returns null so a rule can stay silent.
 */

const COMPARATOR = /^(>=|<=|>|<|\^|~|=)?v?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/i;
const UNKNOWN_WORDS = /lts|latest|current|stable|node|iron|hydrogen|gallium|fermium/i;

function comparatorSatisfied(token: string, major: number): boolean | null {
  if (token === '*' || token === 'x' || token === 'X') return true;
  const m = COMPARATOR.exec(token);
  if (!m) return null;
  const op = m[1] ?? '';
  const target = Number(m[2]);
  const minor = m[3];
  const minorSpecified = minor !== undefined && minor !== 'x' && minor !== '*' && minor !== 'X';
  switch (op) {
    case '>=': return major >= target;
    case '>': return major > target || (major === target && minorSpecified);
    case '<=': return major <= target;
    case '<': return major < target || (major === target && minorSpecified && Number(minor) > 0);
    default: return major === target; // exact, ^ and ~ all pin the major
  }
}

/** True/false when the range can be judged, null when it cannot (aliases like lts/*, hyphen ranges, empty). */
export function majorSatisfies(range: string, major: number): boolean | null {
  const cleaned = range.trim();
  if (!cleaned || UNKNOWN_WORDS.test(cleaned) || /\s-\s/.test(cleaned)) return null;

  let unknown = false;
  for (const alternative of cleaned.split('||')) {
    const tokens = alternative.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) { unknown = true; continue; }
    const results = tokens.map(token => comparatorSatisfied(token, major));
    if (results.some(r => r === null)) { unknown = true; continue; }
    if (results.every(Boolean)) return true;
  }
  return unknown ? null : false;
}

const LTS_MAJORS = [18, 20, 22, 24];

/** The lowest long-term-support major that satisfies the range, or null if none can be chosen. */
export function lowestSupportedMajor(range: string): number | null {
  for (const major of LTS_MAJORS) {
    if (majorSatisfies(range, major) === true) return major;
  }
  return null;
}

export interface WorkflowNodeVersion {
  raw: string;
  major: number;
  kind: 'scalar' | 'matrix';
  /** 1-based line in the workflow file. */
  line: number;
}

const SCALAR = /^\s*(?:-\s+)?node-version:\s*(.+?)\s*$/;
const MATRIX = /^\s*(?:-\s+)?(?:node|node-version|nodeVersion|node_version):\s*\[(.*)\]\s*(?:#.*)?$/;
const VERSION = /^v?(\d+)(?:\.(?:\d+|x|\*)){0,2}$/i;

const unquote = (value: string) => value.replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2');

/** Node versions a GitHub Actions workflow runs on. Expressions, version files and aliases are skipped. */
export function parseWorkflowNodeVersions(yaml: string): WorkflowNodeVersion[] {
  const found: WorkflowNodeVersion[] = [];
  yaml.split('\n').forEach((text, index) => {
    const line = index + 1;
    const matrix = MATRIX.exec(text);
    if (matrix) {
      for (const item of matrix[1].split(',')) {
        const raw = unquote(item);
        const version = VERSION.exec(raw);
        if (version) found.push({ raw, major: Number(version[1]), kind: 'matrix', line });
      }
      return;
    }
    const scalar = SCALAR.exec(text);
    if (!scalar) return;
    const raw = unquote(scalar[1]);
    if (raw.includes('${{') || raw.startsWith('[')) return;
    const version = VERSION.exec(raw);
    if (version) found.push({ raw, major: Number(version[1]), kind: 'scalar', line });
  });
  return found;
}
