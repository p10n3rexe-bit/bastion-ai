import tsParser from '@typescript-eslint/parser';

const rules = {
  'no-eval':'error',
  'no-implied-eval':'error',
  'no-new-func':'error',
  'no-debugger':'error',
  'no-duplicate-case':'error',
  'no-unreachable':'error',
  'no-unsafe-finally':'error',
};

export default [
  { ignores:['**/dist/**','**/node_modules/**','**/scratch/**','**/generated_images/**'] },
  { files:['src/**/*.ts','tests/**/*.ts','web/**/*.ts'], languageOptions:{parser:tsParser}, rules },
  { files:['scripts/**/*.mjs','web/tests/**/*.mjs','eslint.config.mjs'], rules },
];
