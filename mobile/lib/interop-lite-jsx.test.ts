import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { View, Text, opaque, flags, rules } = vi.hoisted(() => ({
  View: () => null,
  Text: () => null,
  opaque: {},
  flags: new Map<string, unknown>(),
  rules: {
    small: { n: [{ s: [3, 1], d: [[{ padding: 4 }]] }] },
    large: { n: [{ s: [4, 1], d: [[{ padding: 8 }]] }], warnings: [{}] },
    clip: { n: [{ s: [1, 1], d: [[{ overflow: 'hidden' }]] }] },
    empty: { n: [{ s: [2, 1] }] },
    'relative-unit': { n: [{ s: [5, 1], d: [[[{}, 'em', [1], 1], 'lineHeight', 1]] }] },
    important: { i: [{ s: [6, 1, 1], d: [[{ padding: 4 }]] }] },
    pressed: {
      n: [{ s: [7, 2], d: [[{ padding: 4 }]], pseudoClasses: { active: true } }],
      active: true,
    },
    'wide-only': { n: [{ s: [8, 1], d: [[{ padding: 4 }]], media: [{}] }] },
    animated: { n: [{ s: [9, 1], d: [], animations: {} }], animation: true },
    'with-variables': { n: [{ s: [10, 1], d: [], variables: [] }], variables: true },
    'named-container': { n: [{ s: [11, 1], d: [], container: {} }], container: true },
  } as Record<string, object>,
}));

vi.mock('react-native', () => ({
  View,
  Text,
  StyleSheet: {
    flatten: (style: unknown[]) => Object.assign({}, ...style.flat(Infinity)),
  },
}));
vi.mock('react-native-css-interop/dist/runtime/native/globals', () => ({ flags }));
vi.mock('react-native-css-interop/dist/runtime/native/styles', () => ({
  getStyle: (name: string) => rules[name],
  opaqueStyles: new WeakMap([[opaque, {}]]),
}));
vi.mock('react-native-css-interop/jsx-runtime', () => ({
  jsx: (type: unknown) => ({ interop: type }),
  jsxs: (type: unknown) => ({ interop: type }),
}));

import { jsx, jsxs } from './interop-lite-jsx';

const Other = () => null;

describe('interop-lite-jsx', () => {
  beforeEach(() => {
    flags.set('enabled', 'true');
  });

  it('renders views and texts without class names directly', () => {
    const style = [{ opacity: 1 }, null, [undefined]];
    expect(jsx(View, { style }, 'a')).toMatchObject({ type: View, key: 'a', props: { style } });
    expect(jsxs(Text, {})).toMatchObject({ type: Text });
  });

  it('resolves static class names in stylesheet order, below inline styles', () => {
    expect(
      jsx(View, { className: 'large small clip empty unknown', testID: 'x' }, 'a')
    ).toMatchObject({
      type: View,
      key: 'a',
      props: { testID: 'x', style: { overflow: 'hidden', padding: 8 } },
    });
    const { props } = jsx(Text, {
      className: 'large clip',
      style: [{ padding: 1 }, null, [{ margin: 2 }]],
    });
    expect(props).toEqual({ style: { overflow: 'hidden', padding: 1, margin: 2 } });
    expect(jsx(View, { className: undefined, style: { padding: 1 } }).props).toEqual({
      style: { padding: 1 },
    });
  });

  it('reuses one style object per class name', () => {
    const [first, second] = [0, 1].map(() => jsx(View, { className: 'small clip' }).props);
    expect((first as { style: object }).style).toBe((second as { style: object }).style);
  });

  it.each([
    'relative-unit',
    'important',
    'pressed',
    'wide-only',
    'animated',
    'with-variables',
    'named-container',
  ])('keeps css-interop for %s', (name) => {
    expect(jsx(View, { className: `small ${name}` })).toEqual({ interop: View });
  });

  it('keeps css-interop for remapped styles and other components', () => {
    expect(jsx(View, { style: [{ opacity: 1 }, [opaque]] })).toEqual({ interop: View });
    expect(jsx(View, { className: 'small', style: opaque })).toEqual({ interop: View });
    expect(jsx(Other, { className: 'small' })).toEqual({ interop: Other });
  });

  it('keeps css-interop until the stylesheet is loaded and for hot reload in dev', () => {
    flags.clear();
    expect(jsx(View, { className: 'small' })).toEqual({ interop: View });
    flags.set('enabled', 'true');
    expect(jsx(View, { className: 'small' })).toMatchObject({ type: View });

    vi.stubEnv('NODE_ENV', 'development');
    expect(jsx(View, { className: 'small' })).toEqual({ interop: View });
    vi.unstubAllEnvs();
  });

  it('is never bypassed by asChild around a plain view or text', () => {
    const offenders = ['app', 'components'].flatMap((root) => {
      const directory = path.resolve(__dirname, '..', root);
      return readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter(
        (file) =>
          file.endsWith('.tsx') &&
          /\basChild\b[^>]*>\s*<(?:View|Text)\b/.test(
            readFileSync(path.join(directory, file), 'utf8')
          )
      );
    });
    expect(offenders).toEqual([]);
  });
});
