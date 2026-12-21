import { build } from 'esbuild';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const react19 = require.resolve('react19');
const jsx19 = require.resolve('react19/jsx-runtime');
const dom19 = require.resolve('react-dom19');

/** Everything except the host bridge runs on the bundled React 19. */
const react19Alias = {
  name: 'react-19-alias',
  setup(build) {
    build.onResolve({ filter: /^react$/ }, () => ({ path: react19 }));
    build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({ path: jsx19 }));
    build.onResolve({ filter: /^react-dom$/ }, () => ({ path: dom19 }));
    build.onResolve({ filter: /^host-react$/ }, () => ({ path: 'react', external: true }));
  },
};

const banner = 'window.__ModuleLoader__.load({ id: \'dsh-cuckoo\', factory: (require) => { var module = { exports: {} }; var exports = module.exports;';
const footer = 'return module.exports; } });';

await build({
  entryPoints: ['src/client/entry.tsx'],
  outfile: 'client/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  external: ['react'],
  loader: { '.css': 'text', '.jpg': 'dataurl' },
  define: { 'process.env.NODE_ENV': '\"production\"' },
  logLevel: 'info',
  plugins: [react19Alias],
  banner: { js: banner },
  footer: { js: footer },
});
