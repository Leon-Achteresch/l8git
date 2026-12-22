import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import ts from 'typescript';
import { afterAll, describe, expect, it } from 'vitest';

import en from '@desktop/locales/en.json';

import { isMobileNamespace, writeMobileLocale } from '../metro-locale';

const locale: Record<string, Record<string, unknown> | undefined> = en;
const mobileRoot = path.resolve(__dirname, '..');
const desktopSrc = path.resolve(mobileRoot, '../src');
const target = mkdtempSync(path.join(tmpdir(), 'l8git-locale-'));

afterAll(() => rmSync(target, { recursive: true, force: true }));

function sources(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => path.join(dir, file));
}

function resolveTsFile(base: string): string | null {
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

function collectSpecifiers(sf: ts.SourceFile): string[] {
  const specs: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && !node.isTypeOnly && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')) &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specs.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specs;
}

function reachableDesktopFiles(entryFiles: string[]): string[] {
  const seen = new Set<string>(entryFiles);
  const queue = [...entryFiles];
  const desktop: string[] = [];
  while (queue.length > 0) {
    const file = queue.pop()!;
    const sf = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, false);
    for (const spec of collectSpecifiers(sf)) {
      let base: string | null = null;
      if (spec === '@/lib/i18n') {
        base = path.join(mobileRoot, 'lib/agents/i18n.ts');
      } else if (spec.startsWith('~/')) {
        base = path.join(mobileRoot, spec.slice(2));
      } else if (spec.startsWith('@desktop/')) {
        base = path.join(desktopSrc, spec.slice('@desktop/'.length));
      } else if (spec.startsWith('@/')) {
        base = path.join(desktopSrc, spec.slice(2));
      } else if (spec.startsWith('.')) {
        base = path.resolve(path.dirname(file), spec);
      }
      if (!base) continue;
      const resolved = resolveTsFile(base);
      if (!resolved || seen.has(resolved) || /\.test\.tsx?$/.test(resolved)) continue;
      seen.add(resolved);
      if (resolved.startsWith(desktopSrc)) desktop.push(resolved);
      queue.push(resolved);
    }
  }
  return desktop;
}

describe('mobile locale bundle', () => {
  it('keeps every namespace the app and all reachable shared desktop code translate from', () => {
    const appEntries = sources(path.join(mobileRoot, 'app'));
    const mobileFiles = ['app', 'components', 'lib'].flatMap((dir) =>
      sources(path.join(mobileRoot, dir))
    );
    const desktopFiles = reachableDesktopFiles(appEntries);
    expect(desktopFiles.length).toBeGreaterThan(50);
    const files = [...new Set([...mobileFiles, ...desktopFiles])];
    const used = new Set<string>();
    for (const file of files) {
      for (const [, name, key] of readFileSync(file, 'utf8').matchAll(/["'`](\w+)\.(\w+)/g)) {
        if (locale[name]?.[key] !== undefined) {
          used.add(name);
        }
      }
    }
    expect(used).toContain('agentReview');
    expect([...used].filter((name) => !isMobileNamespace(name))).toEqual([]);
  });

  it('writes the kept namespaces unchanged and leaves the desktop ones out', () => {
    const file = writeMobileLocale(
      path.join(desktopSrc, 'locales/en.json'),
      path.join(target, 'nested/en.json')
    );
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(written.agentReview).toEqual(en.agentReview);
    expect(written.backendErrors).toEqual(en.backendErrors);
    expect(written).not.toHaveProperty('settings');
  });
});
