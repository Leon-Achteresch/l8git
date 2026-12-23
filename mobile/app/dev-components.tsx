import { Redirect } from 'expo-router';

export default __DEV__
  ? (require('~/components/dev/component-bench') as typeof import('~/components/dev/component-bench'))
      .default
  : () => <Redirect href="/settings" />;
