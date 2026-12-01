/** ESLint configuration for the Worker backend. */
module.exports = {
  root: true,
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: 'module',
  },
  plugins: ['@typescript-eslint'],
  extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
  env: {
    es2022: true,
    node: true,
  },
  rules: {
    // The codebase intentionally uses `any` at API boundaries and in tests.
    '@typescript-eslint/no-explicit-any': 'off',
    // Allow intentionally unused bindings prefixed with underscore.
    '@typescript-eslint/no-unused-vars': [
      'error',
      { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
    ],
    'no-unused-vars': 'off',
  },
  ignorePatterns: ['node_modules', 'dist'],
};
