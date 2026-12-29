// 独立生成评审用 HTML，构建过程不执行 DSH 的入口或插件代码。
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const stress = process.argv.includes('--stress');
const output = resolve(here, stress ? '../../../tmp/magpie-detail-100.html' : '../../../tmp/magpie-detail.html');
const { outputFiles } = await build({
  entryPoints: [resolve(here, 'preview.tsx')],
  bundle: true,
  write: false,
  minify: true,
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.css': 'text' },
  legalComments: 'inline',
  define: { PREVIEW_STRESS: String(stress), 'process.env.NODE_ENV': '"production"' },
  alias: { react: 'react19', 'react-dom': 'react-dom19' },
  plugins: [
    {
      name: 'preview-theme',
      setup(ctx) {
        // 仅在这个离线入口复用仓库的样式顺序，无需改动生产入口或写回主题。
        ctx.onResolve({ filter: /^preview-theme$/ }, () => ({ path: 'preview-theme', namespace: 'preview' }));
        ctx.onLoad({ filter: /.*/, namespace: 'preview' }, () => ({
          resolveDir: here,
          contents: [
            'import { cuckooFontCss as fonts } from "../../../src/themes/cuckoo/fonts.generated.ts"',
            'import reset from ' + JSON.stringify(require.resolve('@astryxdesign/core/reset.css')),
            'import core from ' + JSON.stringify(require.resolve('@astryxdesign/core/astryx.css')),
            'import theme from "../../../src/themes/cuckoo/cuckoo.css"',
            'import layout from "./layout.css"',
            'const style=document.createElement("style");style.textContent=[reset,core,fonts,theme,layout].join("\\n");document.head.append(style)',
          ].join('\n'),
        }));
      },
    },
  ],
});
mkdirSync(dirname(output), { recursive: true });
writeFileSync(
  output,
  `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:; img-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light dark">
<title>Magpie · 服务商详情 | 离线交互原型</title></head><body class="cuckoo-root"><main id="preview"></main>
<script>${outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script></body></html>`,
);
console.log(output);
