import * as React from 'react';
import { View } from 'react-native';

import { GlassPill } from '~/components/ui/glass';

export function useRowPages<T>(rows: readonly T[], initial: number, step: number) {
  const [limit, setLimit] = React.useState(initial);
  const hidden = Math.max(0, rows.length - limit);
  return {
    visible: hidden > 0 ? rows.slice(0, limit) : rows,
    more:
      hidden > 0 ? (
        <View className="items-center px-4 py-3">
          <GlassPill
            label={`Show ${Math.min(hidden, step)} more of ${hidden}`}
            onPress={() => setLimit((current) => current + step)}
          />
        </View>
      ) : null,
  };
}
