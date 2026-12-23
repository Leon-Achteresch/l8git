const REANIMATED = 'react-native-reanimated/src';
const GESTURE_HANDLER = 'react-native-gesture-handler/src';
const SVG = 'react-native-svg/src';

const UNUSED_NATIVE_MODULES = [
  `${REANIMATED}/common/web/index.ts`,
  `${REANIMATED}/component/PerformanceMonitor.tsx`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Bounce.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Flip.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Lightspeed.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Pinwheel.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Roll.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Rotate.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Stretch.ts`,
  `${REANIMATED}/layoutReanimation/defaultAnimations/Zoom.ts`,
  `${REANIMATED}/layoutReanimation/defaultTransitions/CurvedTransition.ts`,
  `${REANIMATED}/layoutReanimation/defaultTransitions/EntryExitTransition.ts`,
  `${REANIMATED}/layoutReanimation/defaultTransitions/FadingTransition.ts`,
  `${REANIMATED}/layoutReanimation/defaultTransitions/JumpingTransition.ts`,
  `${REANIMATED}/layoutReanimation/defaultTransitions/SequencedTransition.ts`,
  `${REANIMATED}/layoutReanimation/web/domUtils.ts`,
  `${REANIMATED}/layoutReanimation/web/index.ts`,
  `${REANIMATED}/screenTransition/index.ts`,
  `${GESTURE_HANDLER}/components/DrawerLayout.tsx`,
  `${GESTURE_HANDLER}/components/GestureButtons.tsx`,
  `${GESTURE_HANDLER}/components/GestureComponents.tsx`,
  `${GESTURE_HANDLER}/components/Pressable/index.ts`,
  `${GESTURE_HANDLER}/components/Swipeable.tsx`,
  `${GESTURE_HANDLER}/components/Text.tsx`,
  `${GESTURE_HANDLER}/components/gestureHandlerRootHOC.tsx`,
  `${GESTURE_HANDLER}/components/touchables/index.ts`,
  `${GESTURE_HANDLER}/handlers/createNativeWrapper.tsx`,
  `${SVG}/utils/fetchData.ts`,
  `${SVG}/xml.tsx`,
];

const DEV_ONLY_NATIVE_MODULES = ['react-native-reanimated/scripts/validate-worklets-version.js'];

const UNUSED_POLYFILLS = ['expo/virtual/streams.js'];

const unusedNative = new Set(UNUSED_NATIVE_MODULES);
const devOnlyNative = new Set(DEV_ONLY_NATIVE_MODULES);

const packagePath = (filePath) => filePath.replace(/\\/g, '/').split('/node_modules/').pop();

function isPrunedModule(filePath, platform, dev) {
  if (platform === 'web' || typeof filePath !== 'string') {
    return false;
  }
  const name = packagePath(filePath);
  return unusedNative.has(name) || (!dev && devOnlyNative.has(name));
}

const isPrunedPolyfill = (filePath) => UNUSED_POLYFILLS.includes(packagePath(filePath));

module.exports = {
  DEV_ONLY_NATIVE_MODULES,
  UNUSED_NATIVE_MODULES,
  UNUSED_POLYFILLS,
  isPrunedModule,
  isPrunedPolyfill,
};
