import type { ElementType, Key, ReactElement } from 'react';
import * as reactRuntime from 'react/jsx-runtime';
import { StyleSheet, Text, View, type StyleProp, type TextStyle } from 'react-native';
import { flags } from 'react-native-css-interop/dist/runtime/native/globals';
import { getStyle, opaqueStyles } from 'react-native-css-interop/dist/runtime/native/styles';
import * as interopRuntime from 'react-native-css-interop/jsx-runtime';

type Jsx = (type: ElementType, props: Record<string, unknown>, key?: Key) => ReactElement;
type StaticRule = { s: number[]; d?: [TextStyle][] };

const resolvedStyles = new Map<string, TextStyle | null>();

function isStaticRule(rule: object): rule is StaticRule {
  const { s, d = [], ...conditions } = rule as { s: number[]; d?: unknown[] };
  return (
    Object.keys(conditions).length === 0 &&
    s.length === 2 &&
    d.every(
      (entry) =>
        Array.isArray(entry) &&
        entry.length === 1 &&
        typeof entry[0] === 'object' &&
        !Array.isArray(entry[0])
    )
  );
}

function resolveStatic(className: string): TextStyle | null {
  const rules: StaticRule[] = [];
  for (const name of className.split(/\s+/)) {
    const { n = [], warnings: _warnings, ...dynamic } = getStyle(name) ?? {};
    const normal: object[] = n;
    if (Object.keys(dynamic).length > 0 || !normal.every(isStaticRule)) {
      return null;
    }
    rules.push(...normal);
  }
  rules.sort((a, b) => a.s[1] - b.s[1] || a.s[0] - b.s[0]);
  return Object.assign({}, ...rules.flatMap(({ d = [] }) => d.map(([style]) => style)));
}

function staticStyle(className: string): TextStyle | null {
  if (process.env.NODE_ENV === 'development' || !flags.get('enabled')) {
    return null;
  }
  let style = resolvedStyles.get(className);
  if (style === undefined) {
    style = resolveStatic(className);
    resolvedStyles.set(className, style);
  }
  return style;
}

function hasOpaqueStyle(style: unknown): boolean {
  if (Array.isArray(style)) {
    return style.some(hasOpaqueStyle);
  }
  return typeof style === 'object' && style !== null && opaqueStyles.has(style);
}

function lite(plain: Jsx, interop: Jsx): Jsx {
  return (type, props, key) => {
    if ((type !== View && type !== Text) || hasOpaqueStyle(props.style)) {
      return interop(type, props, key);
    }
    if (!('className' in props)) {
      return plain(type, props, key);
    }
    const { className, style, ...rest } = props;
    const base = className ? staticStyle(className as string) : undefined;
    if (base === null) {
      return interop(type, props, key);
    }
    rest.style = style ? StyleSheet.flatten([base, style as StyleProp<TextStyle>]) : base;
    return plain(type, rest, key);
  };
}

export const jsx = lite(reactRuntime.jsx as Jsx, interopRuntime.jsx as Jsx);
export const jsxs = lite(reactRuntime.jsxs as Jsx, interopRuntime.jsxs as Jsx);
export { Fragment } from 'react/jsx-runtime';
