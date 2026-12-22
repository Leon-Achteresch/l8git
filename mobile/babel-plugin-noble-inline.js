const TARGET = /[\\/]@noble[\\/]ciphers[\\/]chacha\.js$/;

module.exports = function nobleInline({ types: t }) {
  return {
    name: 'noble-inline',
    visitor: {
      ExpressionStatement(path, state) {
        const { expression } = path.node;
        if (
          !TARGET.test(state.filename ?? '') ||
          !t.isAssignmentExpression(expression, { operator: '=' }) ||
          !t.isIdentifier(expression.left) ||
          !t.isCallExpression(expression.right) ||
          !t.isIdentifier(expression.right.callee, { name: 'rotl' }) ||
          !t.isNumericLiteral(expression.right.arguments[1])
        ) {
          return;
        }
        const word = () => t.cloneNode(expression.left);
        const [value, bits] = expression.right.arguments;
        const assign = (next) =>
          t.expressionStatement(t.assignmentExpression('=', word(), next));
        path.replaceWithMultiple([
          assign(value),
          assign(
            t.binaryExpression(
              '|',
              t.binaryExpression('<<', word(), bits),
              t.binaryExpression('>>>', word(), t.numericLiteral(32 - bits.value))
            )
          ),
        ]);
      },
    },
  };
};
