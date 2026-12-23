import type { ElementType, Key, ReactElement } from 'react';
import * as reactRuntime from 'react/jsx-runtime';
import { View } from 'react-native';
import { opaqueStyles } from 'react-native-css-interop/dist/runtime/native/styles';
import * as interopRuntime from 'react-native-css-interop/jsx-runtime';

type Jsx = (type: ElementType, props: Record<string, unknown>, key?: Key) => ReactElement;

function hasOpaqueStyle(style: unknown): boolean {
  if (Array.isArray(style)) {
    return style.some(hasOpaqueStyle);
  }
  return typeof style === 'object' && style !== null && opaqueStyles.has(style);
}

function lite(plain: Jsx, interop: Jsx): Jsx {
  return (type, props, key) =>
    type === View && !('className' in props) && !hasOpaqueStyle(props.style)
      ? plain(type, props, key)
      : interop(type, props, key);
}

export const jsx = lite(reactRuntime.jsx as Jsx, interopRuntime.jsx as Jsx);
export const jsxs = lite(reactRuntime.jsxs as Jsx, interopRuntime.jsxs as Jsx);
export { Fragment } from 'react/jsx-runtime';
