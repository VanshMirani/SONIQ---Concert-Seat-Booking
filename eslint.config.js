import js from '@eslint/js'
import react from 'eslint-plugin-react'
import globals from 'globals'
export default [
  { ignores: ['dist/**', 'coverage/**', 'node_modules/**', 'data/**', 'docs/**'] },
  js.configs.recommended,
  {
    files: ['scripts/*browser*.js', 'scripts/showcase-data.js', 'scripts/record-demo.js'],
    languageOptions: { globals: globals.browser },
  },
  { files: ['**/*.js', '**/*.mjs'], languageOptions: { globals: globals.node } },
  {
    files: ['src/**/*.{js,jsx}'],
    plugins: { react },
    languageOptions: { globals: globals.browser, parserOptions: { ecmaFeatures: { jsx: true } } },
    rules: { 'react/jsx-uses-vars': 'error', 'react/jsx-key': 'error', 'react/jsx-no-undef': 'error' },
  },
]
