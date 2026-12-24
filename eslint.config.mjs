import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

// Note (R56-03): This workspace uses TypeScript 7.0.2, and the installed
// @typescript-eslint/parser (8.x) throws "typescript-eslint does not support TS 7.0."
// Keep src/** and server/** ignored here until typescript-eslint supports TS >=7.0
// (or a side-by-side TS 6 API package is explicitly adopted). Use `npm run lint:report`
// for a non-blocking TypeScript strict-unused/type diagnostics report.
export default [
  {
    ignores: ['dist/**/*', 'dev-dist/**/*', 'node_modules/**/*', 'src/**/*', 'server/**/*', 'eslint-report.json'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
