// 验收用 React 19 浏览器 bundle（仅本地验收 harness 用；输出到 tmp/acceptance/react-browser.js，gitignored，不入库）。
// 用法：node scripts/acceptance/build-react-browser.mjs
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const react19 = require.resolve('react19');
const dom19 = require.resolve('react-dom19');
const entry = path.join(ROOT, 'tmp', 'acceptance', 'react-browser-entry.js');
const out = path.join(ROOT, 'tmp', 'acceptance', 'react-browser.js');
fs.mkdirSync(path.dirname(entry), { recursive: true });
fs.writeFileSync(entry, [
  "import * as React from 'react19';",
  "import * as ReactDOMClient from 'react-dom19/client';",
  'window.React = React;',
  'window.ReactDOMClient = ReactDOMClient;',
].join('\n'));
const res = await build({
  entryPoints: [entry], outfile: 'react-browser.js', write: false, bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'react-alias', setup(b) { b.onResolve({ filter: /^react$/ }, () => ({ path: react19 })); b.onResolve({ filter: /^react-dom$/ }, () => ({ path: dom19 })); } }],
  logLevel: 'silent',
});
fs.writeFileSync(out, res.outputFiles[0].contents);
console.log('built ' + out + ' (' + res.outputFiles[0].contents.length + ' bytes)');