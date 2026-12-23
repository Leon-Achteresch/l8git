const path = require('node:path');
const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const { writeMobileLocale } = require('./metro-locale');
const { isPrunedModule, isPrunedPolyfill } = require('./metro-prune');

const projectRoot = __dirname;
const repoRoot = path.resolve(projectRoot, '..');
const desktopSrc = path.resolve(repoRoot, 'src');

const config = getDefaultConfig(projectRoot);

config.watchFolders = [repoRoot];

config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(repoRoot, 'node_modules'),
];

config.serializer.processModuleFilter = (module) => !isPrunedPolyfill(module.path);

const aliases = [
  ['@desktop/', desktopSrc],
  ['~/', projectRoot],
  ['@/', desktopSrc],
];

const exactAliases = new Map([
  ['@/lib/i18n', path.resolve(projectRoot, 'lib/agents/i18n.ts')],
  [
    '@desktop/locales/en.json',
    writeMobileLocale(
      path.resolve(desktopSrc, 'locales/en.json'),
      path.resolve(projectRoot, 'node_modules/.cache/l8git/en.json')
    ),
  ],
]);

const INTEROP_JSX_RUNTIMES = new Set([
  'nativewind/jsx-runtime',
  'react-native-css-interop/jsx-runtime',
]);
const LITE_JSX_RUNTIME = path.resolve(projectRoot, 'lib/interop-lite-jsx.ts');

const upstreamResolveRequest = config.resolver.resolveRequest;

function resolveUpstream(context, moduleName, platform) {
  const resolution = (upstreamResolveRequest ?? context.resolveRequest)(
    context,
    moduleName,
    platform
  );
  return isPrunedModule(resolution.filePath, platform, context.dev)
    ? { type: 'empty' }
    : resolution;
}

const isBareSpecifier = (name) => !name.startsWith('.') && !path.isAbsolute(name);

const isInsideProject = (filePath) =>
  typeof filePath === 'string' && !path.relative(projectRoot, filePath).startsWith('..');

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === 'web' && moduleName === 'expo-secure-store') {
    return { type: 'sourceFile', filePath: path.resolve(projectRoot, 'lib/securestore-web.js') };
  }

  if (
    platform !== 'web' &&
    INTEROP_JSX_RUNTIMES.has(moduleName) &&
    context.originModulePath !== LITE_JSX_RUNTIME
  ) {
    return { type: 'sourceFile', filePath: LITE_JSX_RUNTIME };
  }

  const exact = exactAliases.get(moduleName);
  if (exact) {
    return { type: 'sourceFile', filePath: exact };
  }

  for (const [prefix, target] of aliases) {
    if (moduleName.startsWith(prefix)) {
      const absolute = path.join(target, moduleName.slice(prefix.length));
      const originDir = context.originModulePath
        ? path.dirname(context.originModulePath)
        : projectRoot;
      let relative = path.relative(originDir, absolute);
      if (!relative.startsWith('.')) {
        relative = `./${relative}`;
      }
      return resolveUpstream(context, relative, platform);
    }
  }

  if (isBareSpecifier(moduleName) && !isInsideProject(context.originModulePath)) {
    return resolveUpstream(
      { ...context, originModulePath: path.join(projectRoot, 'index.js') },
      moduleName,
      platform
    );
  }

  return resolveUpstream(context, moduleName, platform);
};

module.exports = withNativeWind(config, { input: './global.css' });
