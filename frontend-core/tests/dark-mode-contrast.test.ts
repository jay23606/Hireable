import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const PROJECT_ROOT = path.resolve(__dirname, '..');

type Rgb = [number, number, number];

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function hslToRgb(h: number, s: number, l: number): Rgb {
  const sat = s / 100;
  const light = l / 100;
  const k = (n: number): number => (n + h / 30) % 12;
  const a = sat * Math.min(light, 1 - light);
  const f = (n: number): number =>
    light - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [Math.round(255 * f(0)), Math.round(255 * f(8)), Math.round(255 * f(4))];
}

function relativeLuminance([r, g, b]: Rgb): number {
  const toLinear = (channel: number): number => {
    const normalized = channel / 255;
    return normalized <= 0.03928
      ? normalized / 12.92
      : Math.pow((normalized + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);
}

function contrastRatio(fg: Rgb, bg: Rgb): number {
  const l1 = relativeLuminance(fg);
  const l2 = relativeLuminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function blend(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return [
    Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
    Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
    Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
  ];
}

function parseRootTokens(css: string): Map<string, Rgb> {
  const tokens = new Map<string, Rgb>();
  const re = /--([a-z0-9-]+):\s*(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)%\s+(\d+(?:\.\d+)?)%\s*;/gi;
  let match: RegExpExecArray | null = re.exec(css);
  while (match !== null) {
    tokens.set(match[1], hslToRgb(Number(match[2]), Number(match[3]), Number(match[4])));
    match = re.exec(css);
  }
  return tokens;
}

function walkSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkSourceFiles(fullPath));
    } else if (/\.(ts|tsx|css)$/.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

describe('dark-mode WCAG AA contrast (H-119 / #124)', () => {
  it('ensures every semantic token pair in globals.css meets WCAG AA 4.5:1', () => {
    const globalsCss = fs.readFileSync(path.join(PROJECT_ROOT, 'app/globals.css'), 'utf8');
    const tokens = parseRootTokens(globalsCss);

    const pairs: Array<[string, string]> = [
      ['foreground', 'background'],
      ['card-foreground', 'card'],
      ['popover-foreground', 'popover'],
      ['primary-foreground', 'primary'],
      ['secondary-foreground', 'secondary'],
      ['muted-foreground', 'background'],
      ['muted-foreground', 'muted'],
      ['muted-foreground', 'card'],
      ['accent-foreground', 'accent'],
      ['destructive-foreground', 'destructive'],
      ['brand-foreground', 'brand'],
      ['success-foreground', 'success'],
      ['warning-foreground', 'warning'],
    ];

    for (const [fgName, bgName] of pairs) {
      const fg = tokens.get(fgName);
      const bg = tokens.get(bgName);
      expect(fg, `Missing CSS token --${fgName}`).toBeDefined();
      expect(bg, `Missing CSS token --${bgName}`).toBeDefined();
      const ratio = contrastRatio(fg!, bg!);
      expect(ratio, `--${fgName} on --${bgName} contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('ensures replacement foreground colors pass 4.5:1 on all dark and composited surfaces', () => {
    const surfaces: Record<string, Rgb> = {
      'stone-950': hexToRgb('#0c0a09'),
      'stone-900': hexToRgb('#1c1917'),
      'stone-800': hexToRgb('#292524'),
      card: hexToRgb('#28201e'),
      'red-600/10 on stone-900': blend(hexToRgb('#dc2626'), hexToRgb('#1c1917'), 0.1),
      'red-600/10 on card': blend(hexToRgb('#dc2626'), hexToRgb('#28201e'), 0.1),
    };
    const foregrounds: Record<string, Rgb> = {
      'stone-400': hexToRgb('#a8a29e'),
      'red-400': hexToRgb('#f87171'),
      'orange-400': hexToRgb('#fb923c'),
      'emerald-400': hexToRgb('#34d399'),
    };

    for (const [fgName, fg] of Object.entries(foregrounds)) {
      for (const [surfaceName, bg] of Object.entries(surfaces)) {
        const ratio = contrastRatio(fg, bg);
        expect(ratio, `${fgName} on ${surfaceName} contrast ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('eliminates failing low-contrast foreground classes across app/ and components/', () => {
    const files = [
      ...walkSourceFiles(path.join(PROJECT_ROOT, 'app')),
      ...walkSourceFiles(path.join(PROJECT_ROOT, 'components')),
    ];
    const forbidden = /(?:^|[\s"'`:{!])(text-stone-500|text-stone-600|text-\[#D93829\]|text-red-600|text-orange-600|text-white\/40)(?![\w-])/i;
    const violations: string[] = [];

    for (const file of files) {
      const lines = fs.readFileSync(file, 'utf8').split('\n');
      lines.forEach((line, index) => {
        const match = forbidden.exec(line);
        if (match) {
          violations.push(`${path.relative(PROJECT_ROOT, file)}:${index + 1} -> ${match[1]}`);
        }
      });
    }

    expect(violations).toEqual([]);
  });

  it('uses positive emerald color for passing interview scores instead of red', () => {
    const resultsPage = fs.readFileSync(
      path.join(PROJECT_ROOT, 'app/(dashboard)/dashboard/interview/results/[id]/page.tsx'),
      'utf8',
    );
    expect(resultsPage).toContain("qf.score >= 70 ? 'text-emerald-400'");
    expect(resultsPage).toContain("cs.score >= cs.benchmark ? 'text-emerald-400'");
    expect(resultsPage).toContain("results.overallReadinessDelta >= 0 ? 'text-emerald-400'");
  });

  it('uses accessible active nav and sign-out colors in Sidebar and AdminShell', () => {
    const sidebar = fs.readFileSync(path.join(PROJECT_ROOT, 'components/dashboard/Sidebar.tsx'), 'utf8');
    const adminShell = fs.readFileSync(path.join(PROJECT_ROOT, 'components/layout/admin-shell.tsx'), 'utf8');

    expect(sidebar).toContain('bg-red-600/10 text-red-400');
    expect(sidebar).not.toContain('text-white/40');
    expect(adminShell).toContain('bg-red-600/10 text-red-400');
  });
});
