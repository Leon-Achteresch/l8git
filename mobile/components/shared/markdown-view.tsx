import * as React from 'react';
import { Linking, ScrollView, Text as RNText, View, type TextStyle } from 'react-native';

import {
  highlightCode,
  parseMarkdown,
  type CodeTone,
  type MdBlock,
  type MdSpan,
} from '~/components/shared/markdown';
import { Text } from '~/components/ui/text';
import { fonts, palette } from '~/lib/theme';
import { cn } from '~/lib/utils';

const HEADING_CLASS: Record<number, string> = {
  1: 'text-xl font-bold tracking-tight',
  2: 'text-lg font-bold tracking-tight',
  3: 'text-base font-semibold',
  4: 'text-sm font-semibold',
  5: 'text-sm font-medium',
  6: 'text-xs font-medium uppercase tracking-widest',
};

const SPAN_CLASS = 'text-foreground text-base';

const TONE_STYLE: Record<Exclude<CodeTone, 'plain'>, TextStyle> = {
  comment: { color: palette.mutedForeground },
  string: { color: palette.git.added },
  number: { color: palette.git.tag },
  keyword: { color: palette.git.merge },
};

const CODE_LINE: TextStyle = {
  color: palette.foreground,
  fontFamily: fonts.mono,
  fontSize: 11,
  lineHeight: 17,
};

function spanStyle(span: MdSpan): TextStyle | null {
  if (!span.code && !span.bold && !span.italic && !span.strike && !span.href) {
    return null;
  }
  const style: TextStyle = {};
  if (span.code) {
    style.fontFamily = fonts.mono;
    style.fontSize = 12;
    style.backgroundColor = 'rgba(255,255,255,0.08)';
    style.color = palette.foreground;
  } else if (span.bold) {
    style.fontFamily = fonts.semibold;
  } else if (span.italic) {
    style.fontStyle = 'italic';
  }
  if (span.strike) {
    style.textDecorationLine = 'line-through';
    style.color = palette.mutedForeground;
  }
  if (span.href) {
    style.color = palette.git.branch;
    style.textDecorationLine = 'underline';
  }
  return style;
}

function spanNodes(spans: readonly MdSpan[], onLinkPress: (href: string) => void) {
  return spans.map((span, index) => {
    const { href, text } = span;
    const style = spanStyle(span);
    return style ? (
      <RNText key={index} style={style} onPress={href ? () => onLinkPress(href) : undefined}>
        {text}
      </RNText>
    ) : (
      text
    );
  });
}

function textClass(spans: readonly MdSpan[], ...classes: (string | undefined)[]): string {
  return cn(...classes, spans.length > 0 && SPAN_CLASS);
}

const CHUNK_LINES = 12;

const CodeLine = React.memo(function CodeLine({ line }: { line: string }) {
  return (
    <RNText numberOfLines={1} style={CODE_LINE}>
      {highlightCode(line).map(({ text, tone }, index) =>
        tone === 'plain' ? (
          text
        ) : (
          <RNText key={index} style={TONE_STYLE[tone]}>
            {text}
          </RNText>
        )
      )}
    </RNText>
  );
});

const CodeChunk = React.memo(function CodeChunk({ code }: { code: string }) {
  return code.split('\n').map((line, index) => <CodeLine key={index} line={line} />);
});

function CodeBlock({ lang, lines }: { lang: string | null; lines: readonly string[] }) {
  return (
    <View className="bg-card overflow-hidden rounded-3xl">
      {lang ? (
        <View className="border-white/5 bg-white/5 border-b px-4 py-1.5">
          <Text className="text-muted-foreground font-mono text-2xs">{lang}</Text>
        </View>
      ) : null}
      <ScrollView
        horizontal
        bounces={false}
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ minWidth: '100%', paddingHorizontal: 16, paddingVertical: 12 }}>
        <View>
          {Array.from({ length: Math.ceil(lines.length / CHUNK_LINES) }, (_, index) => (
            <CodeChunk
              key={index}
              code={lines.slice(index * CHUNK_LINES, (index + 1) * CHUNK_LINES).join('\n')}
            />
          ))}
        </View>
      </ScrollView>
    </View>
  );
}

function Block({
  block,
  onLinkPress,
  textClassName,
}: {
  block: MdBlock;
  onLinkPress: (href: string) => void;
  textClassName?: string;
}) {
  if (block.type === 'code') {
    return <CodeBlock lang={block.lang} lines={block.lines} />;
  }

  if (block.type === 'rule') {
    return <View className="bg-white/10 h-px w-full" />;
  }

  if (block.type === 'heading') {
    return (
      <Text
        className={textClass(
          block.spans,
          'text-foreground',
          HEADING_CLASS[block.level] ?? HEADING_CLASS[6]
        )}>
        {spanNodes(block.spans, onLinkPress)}
      </Text>
    );
  }

  if (block.type === 'quote') {
    return (
      <View className="border-white/15 border-l-2 pl-3">
        <Text
          className={textClass(
            block.spans,
            'text-muted-foreground text-sm leading-5',
            textClassName
          )}>
          {spanNodes(block.spans, onLinkPress)}
        </Text>
      </View>
    );
  }

  if (block.type === 'list') {
    return (
      <View className="gap-1">
        {block.items.map((item, index) => (
          <View
            key={index}
            style={{ paddingLeft: item.indent * 14 }}
            className="flex-row items-start gap-2">
            <Text className="text-muted-foreground w-4 text-right text-sm leading-5">
              {item.checked === null
                ? block.ordered
                  ? `${index + 1}.`
                  : '•'
                : item.checked
                  ? '✓'
                  : '○'}
            </Text>
            <Text
              className={textClass(
                item.spans,
                'text-foreground flex-1 text-sm leading-5',
                item.checked ? 'text-muted-foreground line-through' : undefined,
                textClassName
              )}>
              {spanNodes(item.spans, onLinkPress)}
            </Text>
          </View>
        ))}
      </View>
    );
  }

  return (
    <Text className={textClass(block.spans, 'text-foreground text-sm leading-5', textClassName)}>
      {spanNodes(block.spans, onLinkPress)}
    </Text>
  );
}

export type MarkdownViewProps = {
  content?: string | null;
  children?: string;
  onLinkPress?: (href: string) => void;
  textClassName?: string;
  className?: string;
};

export function MarkdownView({
  content,
  children,
  onLinkPress,
  textClassName,
  className,
}: MarkdownViewProps) {
  const source = content ?? children ?? '';
  const blocks = React.useMemo(() => parseMarkdown(source), [source]);

  const handleLink = React.useCallback(
    (href: string) => {
      if (onLinkPress) {
        onLinkPress(href);
        return;
      }
      void Linking.openURL(href).catch(() => undefined);
    },
    [onLinkPress]
  );

  if (blocks.length === 0) {
    return null;
  }

  return (
    <View className={cn('gap-2.5', className)}>
      {blocks.map((block, index) => (
        <Block
          key={index}
          block={block}
          onLinkPress={handleLink}
          textClassName={textClassName}
        />
      ))}
    </View>
  );
}
