import js from '@eslint/js';
import globals from 'globals';

// AI_RULES: ES modules only, no console, no CommonJS, no var.
const noCommonJs = [
  'error',
  { selector: "CallExpression[callee.name='require']", message: 'Use ES module import instead of require().' },
  {
    selector: "MemberExpression[object.name='module'][property.name='exports']",
    message: 'Use export instead of module.exports.',
  },
  { selector: "MemberExpression[object.name='exports']", message: 'Use export instead of exports.x.' },
];

const shared = {
  ...js.configs.recommended.rules,
  'no-console': 'error',
  'no-var': 'error',
  'prefer-const': 'error',
  'no-restricted-syntax': noCommonJs,
  'no-unused-vars': ['error', { argsIgnorePattern: '^_|^next$|^req$|^res$', varsIgnorePattern: '^_' }],
};

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/coverage/**', 'backend/docs/**'] },
  {
    files: ['backend/**/*.js', 'eslint.config.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: globals.node },
    rules: shared,
  },
  {
    files: ['frontend/**/*.{js,jsx}'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    // Without a React plugin, components used only in JSX look unused; PascalCase names are exempt.
    rules: { ...shared, 'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]', argsIgnorePattern: '^_' }] },
  },
  {
    files: ['frontend/**/vite.config.js'],
    languageOptions: { globals: globals.node },
  },
];
