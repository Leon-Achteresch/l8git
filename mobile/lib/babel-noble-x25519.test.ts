import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { x25519 } from '@noble/curves/ed25519.js';
import { hexToBytes } from '@noble/hashes/utils.js';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { transformSync } = require('@babel/core');
const plugin = require('../babel-plugin-noble-x25519.js');
const filename = require.resolve('@noble/curves/ed25519.js');
const mobileRoot = path.resolve(__dirname, '..');

function transform(code: string, file = filename): string {
  return transformSync(code, {
    babelrc: false,
    comments: false,
    configFile: false,
    filename: file,
    plugins: [plugin, require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code;
}

function load(): { x25519: typeof x25519 } {
  const exports = {} as { x25519: typeof x25519 };
  new Function('require', 'exports', transform(readFileSync(filename, 'utf8')))(
    createRequire(filename),
    exports
  );
  return exports;
}

describe('babel-plugin-noble-x25519', () => {
  test('ships x25519 without the unused curve features', () => {
    const code = transform(readFileSync(filename, 'utf8'));
    expect(Object.keys(load())).toEqual(['x25519']);
    expect(code).not.toMatch(/frost|oprf|hash-to-curve|sha2|ristretto|eddsa\b/i);
    for (const helper of ['ed25519_pow_2_252_3', 'adjustScalarBytes', 'uvRatio']) {
      expect(code).toContain(`function ${helper}(`);
    }
  });

  test('matches the RFC 7748 vectors', () => {
    const pruned = load().x25519;
    for (const [scalar, u, expected] of [
      [
        'a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4',
        'e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c',
        'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552',
      ],
      [
        '4b66e9d4d1b4673c5ad22691957d6af5c11b6421e0ea01d42ca4169e7918ba0d',
        'e5210f12786811d3f4b7959d0538ae2c31dbe7106fc03c3efc4cd549c715a493',
        '95cbde9476e8907d7aade45cb4b873f88b595a68799fa152e6f8f7647aac7957',
      ],
    ]) {
      expect(pruned.scalarMult(hexToBytes(scalar), hexToBytes(u))).toEqual(hexToBytes(expected));
    }
  });

  test('derives the same keys and secrets as the untouched module', () => {
    const pruned = load().x25519;
    for (let i = 0; i < 10; i += 1) {
      const mine = pruned.utils.randomSecretKey();
      const theirs = x25519.getPublicKey(x25519.utils.randomSecretKey());
      expect(pruned.getPublicKey(mine)).toEqual(x25519.getPublicKey(mine));
      expect(pruned.scalarMult(mine, pruned.GuBytes)).toEqual(x25519.getPublicKey(mine));
      expect(pruned.getSharedSecret(mine, theirs)).toEqual(x25519.getSharedSecret(mine, theirs));
    }
    expect(() => pruned.getSharedSecret(new Uint8Array(32).fill(1), new Uint8Array(32))).toThrow();
  });

  test('leaves other files alone', () => {
    expect(transform('export const unused = 1;', '/app/lib/other.js')).toContain('unused = 1');
  });

  test('covers every name the app imports from the module', () => {
    const imported = new Set<string>();
    for (const root of ['app', 'components', 'lib', '../src']) {
      for (const file of readdirSync(path.join(mobileRoot, root), {
        recursive: true,
        encoding: 'utf8',
      })) {
        if (!/\.tsx?$/.test(file)) continue;
        for (const [, names] of readFileSync(path.join(mobileRoot, root, file), 'utf8').matchAll(
          /import \{([^}]+)\} from ['"]@noble\/curves\/ed25519\.js['"]/g
        )) {
          for (const name of names.split(',')) imported.add(name.trim());
        }
      }
    }
    expect([...imported]).toEqual(['x25519']);
  });
});
