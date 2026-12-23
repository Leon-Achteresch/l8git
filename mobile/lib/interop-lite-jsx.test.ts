import { describe, expect, it, vi } from 'vitest';

const { View, Text, opaque } = vi.hoisted(() => ({
  View: () => null,
  Text: () => null,
  opaque: {},
}));

vi.mock('react-native', () => ({ View, Text }));
vi.mock('react-native-css-interop/dist/runtime/native/styles', () => ({
  opaqueStyles: new WeakMap([[opaque, {}]]),
}));
vi.mock('react-native-css-interop/jsx-runtime', () => ({
  jsx: (type: unknown) => ({ interop: type }),
  jsxs: (type: unknown) => ({ interop: type }),
}));

import { jsx, jsxs } from './interop-lite-jsx';

describe('interop-lite-jsx', () => {
  it('renders plain views without the css-interop wrapper', () => {
    expect(jsx(View, { style: [{ opacity: 1 }, null, [undefined]] }, 'a')).toMatchObject({
      type: View,
      key: 'a',
    });
    expect(jsxs(View, {})).toMatchObject({ type: View });
  });

  it('keeps css-interop for class names, remapped styles and other components', () => {
    expect(jsx(View, { className: undefined })).toEqual({ interop: View });
    expect(jsx(View, { style: [{ opacity: 1 }, [opaque]] })).toEqual({ interop: View });
    expect(jsx(Text, {})).toEqual({ interop: Text });
  });
});
