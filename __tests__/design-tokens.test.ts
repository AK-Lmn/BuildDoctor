import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = process.cwd();
const css = fs.readFileSync(path.join(ROOT, 'app/globals.css'), 'utf8');
const theme = css.slice(css.indexOf('@theme'), css.indexOf('@layer base'));

const colors: Record<string, string> = {};
for (const [, name, hex] of theme.matchAll(/--color-([a-z-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)) colors[name] = hex;

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(v => (v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function ratio(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES = ['canvas', 'surface', 'raised', 'sunken'];
const TEXT = ['fg', 'fg-muted', 'accent-text', 'critical', 'high', 'medium', 'low', 'info'];

describe('design tokens (WCAG AAA)', () => {
  it('declares every token the components rely on', () => {
    for (const name of [...SURFACES, ...TEXT, 'line-strong', 'accent', 'accent-hover', 'accent-active', 'on-accent', 'on-critical']) {
      expect(colors[name], `--color-${name}`).toBeDefined();
    }
  });

  it.each(TEXT.flatMap(t => SURFACES.map(s => [t, s] as const)))('text %s on %s is at least 7:1', (text, surface) => {
    expect(ratio(colors[text], colors[surface])).toBeGreaterThanOrEqual(7);
  });

  it.each(['accent', 'accent-hover', 'accent-active'])('on-accent text on %s is at least 7:1', fill => {
    expect(ratio(colors['on-accent'], colors[fill])).toBeGreaterThanOrEqual(7);
  });

  it('on-critical text on the critical fill is at least 7:1', () => {
    expect(ratio(colors['on-critical'], colors.critical)).toBeGreaterThanOrEqual(7);
  });

  it.each(SURFACES.slice(0, 3))('control boundaries (line-strong) reach 3:1 on %s', surface => {
    expect(ratio(colors['line-strong'], colors[surface])).toBeGreaterThanOrEqual(3);
  });
});

describe('no styling outside the token layer', () => {
  const EXEMPT = new Set(['app/opengraph-image.tsx']); // next/og renders with satori, which only understands inline style

  function tsxFiles(dir: string): string[] {
    return fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true }).flatMap(entry => {
      const rel = path.posix.join(dir, entry.name);
      if (entry.isDirectory()) return tsxFiles(rel);
      return rel.endsWith('.tsx') && !EXEMPT.has(rel) ? [rel] : [];
    });
  }
  const files = ['app', 'components'].flatMap(tsxFiles);

  it('finds the component files', () => {
    expect(files.length).toBeGreaterThan(5);
  });

  it('uses no inline style objects', () => {
    const offenders = files.filter(f => /\bstyle=\{/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('hardcodes no hex colors', () => {
    const offenders = files.filter(f => /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b(?![0-9a-zA-Z-])/.test(fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/href="#[a-z-]+"/g, '')));
    expect(offenders).toEqual([]);
  });

  it('keeps the chrome quiet: no uppercase labels, heavy weights, glows, hard shadows or looping decoration', () => {
    const banned = new RegExp(
      String.raw`(?<![\w-])(uppercase|tracking-(wide|wider|widest)|font-(bold|extrabold|black)|shadow-card|shadow-\[|animate-(scan|pulse|ping|bounce)|backdrop-blur[\w-]*|bg-gradient[\w-]*|from-[\w/-]+|hover:scale[\w-]*)(?![\w-])`
    );
    const offenders = files.flatMap(f => {
      const hit = fs.readFileSync(path.join(ROOT, f), 'utf8').match(banned);
      return hit ? [`${f}: ${hit[0]}`] : [];
    });
    expect(offenders).toEqual([]);
  });

  it('uses only 400 to 600 font weights', () => {
    const offenders = files.filter(f => /font-(thin|extralight|light|bold|extrabold|black)/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('imports no JS animation library', () => {
    const offenders = files.filter(f => /from 'framer-motion'/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
