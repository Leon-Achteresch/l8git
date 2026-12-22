import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

describe('mobile locale bundle', () => {
  it('keeps every namespace the app and the shared agent code translate from', () => {
    const files = [
      ...['app', 'components', 'lib'].flatMap((dir) => sources(path.join(mobileRoot, dir))),
      ...sources(path.join(desktopSrc, 'lib/agents')),
      path.join(desktopSrc, 'lib/backend-error.ts'),
    ];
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
