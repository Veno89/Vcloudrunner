module.exports = {
  root: true,
  ignorePatterns: [
    '**/node_modules/**',
    '**/dist/**',
    '**/.next/**',
    '**/drizzle/**'
  ],
  overrides: [
    {
      files: ['**/*.ts', '**/*.tsx'],
      parser: '@typescript-eslint/parser',
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: {
          jsx: true
        }
      },
      env: {
        es2022: true,
        node: true,
        browser: true
      },
      plugins: ['@typescript-eslint', 'react-hooks'],
      extends: [
        'eslint:recommended',
        'plugin:@typescript-eslint/recommended',
        'plugin:react-hooks/recommended'
      ],
      rules: {
        'no-undef': 'off',
        '@typescript-eslint/no-explicit-any': 'off'
      }
    },
    {
      // Loads every visible page in advance, again after each refresh.
      files: ['apps/dashboard/**/*.tsx'],
      excludedFiles: ['apps/dashboard/components/link.tsx'],
      rules: { 'no-restricted-imports': ['error', { paths: [{ name: 'next/link', message: "Use '@/components/link'." }] }] }
    }
  ]
};