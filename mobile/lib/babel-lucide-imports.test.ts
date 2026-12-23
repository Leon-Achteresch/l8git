import { createRequire } from 'node:module';
import { describe, expect, test } from 'vitest';

const require = createRequire(import.meta.url);
const { transformSync } = require('@babel/core');
const plugin = require('../babel-plugin-lucide-imports.js');

function transform(code: string): string[] {
  return transformSync(code, {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['typescript'] },
    plugins: [plugin],
  }).code.split('\n');
}

describe('babel-plugin-lucide-imports', () => {
  test('imports every icon from an existing file of its own', () => {
    const lines = transform(
      `import { Check, AlertTriangle, Image as ImageIcon, FileCode2 } from 'lucide-react-native';`
    );
    expect(lines).toHaveLength(4);
    expect(lines[2]).toBe('import ImageIcon from "lucide-react-native/icons/image";');
    for (const line of lines) {
      expect(() => require.resolve(line.match(/"(.+)"/)![1])).not.toThrow();
    }
  });

  test('leaves types and names without an icon file on the package entry', () => {
    expect(
      transform(`import { Check, type LucideIcon, createLucideIcon } from 'lucide-react-native';`)
    ).toEqual([
      "import { type LucideIcon, createLucideIcon } from 'lucide-react-native';",
      'import Check from "lucide-react-native/icons/check";',
    ]);
    const typeOnly = `import type { LucideIcon } from 'lucide-react-native';`;
    expect(transform(typeOnly)).toEqual([typeOnly]);
  });
});
