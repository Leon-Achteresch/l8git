import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const {
  DEV_ONLY_NATIVE_MODULES,
  UNUSED_NATIVE_MODULES,
  UNUSED_POLYFILLS,
  isPrunedModule,
  isPrunedPolyfill,
} = require('../metro-prune.js');
const mobileRoot = path.resolve(__dirname, '..');
const resolve = (file: string) =>
  [mobileRoot, path.dirname(mobileRoot)]
    .map((root) => path.join(root, 'node_modules', file))
    .find(existsSync);

function sources(roots = ['app', 'components', 'lib'], base = mobileRoot): string[] {
  return roots.flatMap((root) =>
    readdirSync(path.join(base, root), { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
      .map((file) => readFileSync(path.join(base, root, file), 'utf8'))
  );
}

function importedNames(module: string): Set<string> {
  const pattern = new RegExp(`import\\s+(?:\\w+,\\s*)?\\{([^}]+)\\}\\s+from\\s+'${module}'`, 'g');
  return new Set(
    sources().flatMap((code) =>
      [...code.matchAll(pattern)].flatMap(([, names]) =>
        names.split(',').map((name) =>
          name
            .trim()
            .replace(/^type\s+/, '')
            .replace(/\s+as\s+\w+$/, '')
        )
      )
    )
  );
}

function declaredNames(file: string): string[] {
  const code = readFileSync(resolve(file) as string, 'utf8');
  const declared = [
    ...code.matchAll(/export (?:default )?(?:abstract )?(?:const|class|function|enum) (\w+)/g),
  ].map(([, name]) => name);
  const listed = [...code.matchAll(/export \{([^}]+)\}/g)].flatMap(([, names]) =>
    names.split(',').map((name) => name.trim().replace(/^\w+\s+as\s+/, ''))
  );
  return [...declared, ...listed].filter(Boolean);
}

describe('metro prune list', () => {
  it('only names files that exist in the installed versions', () => {
    const missing = [
      ...UNUSED_NATIVE_MODULES,
      ...DEV_ONLY_NATIVE_MODULES,
      ...UNUSED_POLYFILLS,
    ].filter((file) => !resolve(file));
    expect(missing).toEqual([]);
  });

  it.each(['react-native-reanimated', 'react-native-gesture-handler', 'react-native-svg'])(
    'removes nothing the app imports from %s',
    (module) => {
      const imported = importedNames(module);
      expect(imported.size).toBeGreaterThan(0);
      const removed = [...UNUSED_NATIVE_MODULES]
        .filter((file) => file.startsWith(`${module}/`))
        .flatMap(declaredNames);
      expect(removed.filter((name) => imported.has(name))).toEqual([]);
    }
  );

  it('drops web streams only while no code of the app or the shared core asks for them', () => {
    expect(isPrunedPolyfill('/repo/node_modules/expo/virtual/streams.js')).toBe(true);
    expect(isPrunedPolyfill('C:\\repo\\node_modules\\expo\\virtual\\streams.js')).toBe(true);
    expect(isPrunedPolyfill('/repo/node_modules/@react-native/js-polyfills/console.js')).toBe(false);
    expect(isPrunedPolyfill('\0polyfill:external-require')).toBe(false);
    const shared = path.join(path.dirname(mobileRoot), 'src/lib');
    const asking = [...sources(), ...sources(['agents', 'jira', 'platform'], shared)].filter((code) =>
      /\bfetch\(|\b(?:Readable|Writable|Transform|TextDecoder|TextEncoder)Stream\b/.test(code)
    );
    expect(asking).toEqual([]);
  });

  it('prunes native builds only and keeps dev checks in dev', () => {
    const [unused] = [...UNUSED_NATIVE_MODULES];
    const [devOnly] = [...DEV_ONLY_NATIVE_MODULES];
    const at = (file: string) => `/repo/node_modules/${file}`;
    expect(isPrunedModule(at(unused), 'ios', true)).toBe(true);
    expect(isPrunedModule(at(unused), 'android', false)).toBe(true);
    expect(isPrunedModule(at(unused), 'web', false)).toBe(false);
    expect(isPrunedModule(at(devOnly), 'ios', false)).toBe(true);
    expect(isPrunedModule(at(devOnly), 'ios', true)).toBe(false);
    expect(isPrunedModule(at('react/index.js'), 'ios', false)).toBe(false);
    expect(isPrunedModule(undefined, 'ios', false)).toBe(false);
  });
});
