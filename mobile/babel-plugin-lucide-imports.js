const fs = require('node:fs');
const path = require('node:path');

const PACKAGE = 'lucide-react-native';
const EXPORT_LINE = /^export \{ (.+) \} from '\.\/icons\/(.+)\.mjs';$/gm;
const EXPORT_NAME = /default as (\w+)/g;

function readIconFiles() {
  const entry = path.join(path.dirname(require.resolve(PACKAGE)), '../esm/lucide-react-native.mjs');
  const files = new Map();
  for (const [, names, file] of fs.readFileSync(entry, 'utf8').matchAll(EXPORT_LINE)) {
    for (const [, name] of names.matchAll(EXPORT_NAME)) {
      files.set(name, file);
    }
  }
  return files;
}

module.exports = function lucideImports({ types: t }) {
  const iconFiles = readIconFiles();
  return {
    name: 'lucide-imports',
    visitor: {
      ImportDeclaration(importPath) {
        const { node } = importPath;
        if (node.source.value !== PACKAGE || node.importKind === 'type') {
          return;
        }
        const icons = [];
        const rest = [];
        for (const specifier of node.specifiers) {
          const file =
            t.isImportSpecifier(specifier) && specifier.importKind !== 'type'
              ? iconFiles.get(specifier.imported.name)
              : undefined;
          if (file) {
            icons.push(
              t.importDeclaration(
                [t.importDefaultSpecifier(specifier.local)],
                t.stringLiteral(`${PACKAGE}/icons/${file}`)
              )
            );
          } else {
            rest.push(specifier);
          }
        }
        if (icons.length === 0) {
          return;
        }
        importPath.replaceWithMultiple(
          rest.length > 0 ? [t.importDeclaration(rest, node.source), ...icons] : icons
        );
      },
    },
  };
};
