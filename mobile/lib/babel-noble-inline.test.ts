import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { transformSync } = require('@babel/core');
const plugin = require('../babel-plugin-noble-inline.js');
const filename = require.resolve('@noble/ciphers/chacha.js');

function transform(code: string, file = filename): string {
  return transformSync(code, {
    babelrc: false,
    configFile: false,
    filename: file,
    plugins: [plugin, require.resolve('@babel/plugin-transform-modules-commonjs')],
  }).code;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

describe('babel-plugin-noble-inline', () => {
  test('inlines every rotation and keeps the cipher output identical', () => {
    const code = transform(readFileSync(filename, 'utf8'));
    expect(code).not.toMatch(/rotl\)?\(/);

    const inlined: { chacha20poly1305?: typeof chacha20poly1305 } = {};
    new Function('require', 'exports', code)(createRequire(filename), inlined);

    for (const length of [0, 1, 15, 16, 63, 64, 65, 200, 4096, 10_000]) {
      const key = randomBytes(32);
      const nonce = randomBytes(12);
      const plain = randomBytes(length);
      const sealed = chacha20poly1305(key, nonce).encrypt(plain);
      expect(inlined.chacha20poly1305!(key, nonce).encrypt(plain)).toEqual(sealed);
      expect(inlined.chacha20poly1305!(key, nonce).decrypt(sealed)).toEqual(plain);
    }
  });

  test('leaves other files alone', () => {
    expect(transform('x = rotl(x ^ y, 7);', '/app/lib/other.js')).toContain('rotl(x ^ y, 7)');
  });
});
