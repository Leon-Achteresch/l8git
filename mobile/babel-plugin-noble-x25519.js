const TARGET = /[\\/]@noble[\\/]curves[\\/]ed25519\.js$/;
const KEPT_EXPORT = 'x25519';

module.exports = function nobleX25519() {
  return {
    name: 'noble-x25519',
    visitor: {
      Program(program, state) {
        if (!TARGET.test(state.filename ?? '')) {
          return;
        }
        const { scope } = program;
        const live = new Set();

        const mark = (path) => {
          if (live.has(path.node)) {
            return;
          }
          live.add(path.node);
          path.traverse({
            ReferencedIdentifier(reference) {
              const binding = scope.getOwnBinding(reference.node.name);
              if (binding && reference.scope.getBinding(reference.node.name) === binding) {
                mark(binding.path);
              }
            },
          });
        };

        const declarationOf = (statement) =>
          statement.isExportNamedDeclaration() ? statement.get('declaration') : statement;

        mark(scope.getOwnBinding(KEPT_EXPORT).path);
        for (const statement of program.get('body')) {
          if (!statement.isImportDeclaration() && !declarationOf(statement).isDeclaration()) {
            mark(statement);
          }
        }

        for (const statement of program.get('body')) {
          const declaration = declarationOf(statement);
          const parts = statement.isImportDeclaration()
            ? statement.get('specifiers')
            : declaration.isVariableDeclaration()
              ? declaration.get('declarations')
              : declaration.isDeclaration()
                ? [declaration]
                : [statement];
          const unused = parts.filter((part) => !live.has(part.node));
          if (unused.length === parts.length) {
            statement.remove();
          } else {
            for (const part of unused) {
              part.remove();
            }
          }
        }
      },
    },
  };
};
