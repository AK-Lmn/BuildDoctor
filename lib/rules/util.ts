import type { GitHubFile } from '../github/client';
import { rootFile } from '../project-files';
import { createFilePatch } from './diff';
import type { Confidence, RulePatch } from '../types';

export type PackageManager = 'npm' | 'yarn' | 'pnpm' | 'bun';

export const LOCKFILES_BY_PM: Record<PackageManager, string[]> = {
  npm: ['package-lock.json', 'npm-shrinkwrap.json'],
  yarn: ['yarn.lock'],
  pnpm: ['pnpm-lock.yaml'],
  bun: ['bun.lock', 'bun.lockb'],
};

export function parseJsonSafe(content: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(content) as unknown;
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function findFile(files: GitHubFile[], ...names: string[]): GitHubFile | undefined {
  for (const name of names) {
    const found = rootFile(files, name);
    if (found) return found;
  }
  return undefined;
}

/** Package manager named by the root package.json `packageManager` field (Corepack), if any. */
export function declaredPackageManager(files: GitHubFile[]): PackageManager | undefined {
  const pkgFile = findFile(files, 'package.json');
  const field = pkgFile ? (parseJsonSafe(pkgFile.content)?.packageManager as unknown) : undefined;
  if (typeof field !== 'string') return undefined;
  for (const pm of ['pnpm', 'yarn', 'bun', 'npm'] as const) {
    if (field.startsWith(pm)) return pm;
  }
  return undefined;
}

export function installCommand(pm: string | undefined): string {
  return `${pm ?? 'npm'} install`;
}

export function runCommand(pm: string | undefined, script: string): string {
  const manager = pm ?? 'npm';
  return manager === 'npm' ? `npm run ${script}` : `${manager} run ${script}`;
}

/** Keeps the file's existing indentation and trailing newline when re-serializing JSON. */
export function serializeJsonLike(original: string, value: unknown): string {
  const indent = /^([ \t]+)"/m.exec(original)?.[1] ?? '  ';
  return JSON.stringify(value, null, indent) + (original.endsWith('\n') ? '\n' : '');
}

/** Builds a verified modify-patch for a JSON file by mutating its parsed value. */
export function jsonEditPatch(
  file: GitHubFile,
  mutate: (value: Record<string, unknown>) => void,
  description: string,
  confidence: Confidence
): RulePatch | null {
  const parsed = parseJsonSafe(file.content);
  if (!parsed) return null;
  mutate(parsed);
  const after = serializeJsonLike(file.content, parsed);
  if (after === file.content) return null;
  return createFilePatch({ file: file.path, before: file.content, after, description, confidence });
}
