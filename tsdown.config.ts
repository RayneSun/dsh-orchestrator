import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { defineConfig } from 'tsdown'

const require = createRequire(import.meta.url)
const pkg = require('./package.json') as {
  name: string
  dsh: { client: { inject: string[]; external?: string[] } }
}

const deepseekExternal = /^@deepseek-ai\//
const yamlBrowser = {
  name: 'yaml-browser-entry',
  resolveId: (id: string) => id === 'yaml' ? join(dirname(require.resolve('yaml/package.json')), 'browser/index.js') : null,
}
const stylesheets = [
  ['brand.css', require.resolve('./src/client/brand.css')],
  ['orchestrator.css', require.resolve('./src/client/styles.css')],
  ['lead-chat.css', require.resolve('./src/client/lead-chat.css')],
  ['fullcalendar/skeleton.css', require.resolve('@fullcalendar/react/skeleton.css')],
  ['fullcalendar/indigo.css', require.resolve('@fullcalendar/react/themes/breezy/palettes/indigo.css')],
  ['fullcalendar/breezy.css', require.resolve('@fullcalendar/react/themes/breezy/theme.css')],
].map(([name, file]) => {
  const source = readFileSync(file, 'utf8').replace(/url\((\.\.\/\.\.\/assets\/[\w-]+\.svg)\)/g,
    (_, path) => `url(data:image/svg+xml;base64,${readFileSync(join(dirname(file), path), 'base64')})`)
  const css = JSON.stringify(source).replace(
    /url\(\.\/board\/assets\/([\w-]+\.svg)\)/g, `url(" + context.asset("plugins/${pkg.name}/assets/$1") + ")`,
  )
  return `${JSON.stringify(name)}: { text: context => ${css} }`
}).join(', ')

// inject（cordis 服务包）与 external（前端 ModuleLoader 运行时模块表）都不内联进 client bundle。
const clientInject = new Set<string>([...pkg.dsh.client.inject, ...pkg.dsh.client.external ?? []])
const esm = {
  format: ['esm'] as const,
  platform: 'node' as const,
  target: 'es2024',
  fixedExtension: false,
  dts: false,
  sourcemap: false,
  clean: false,
  splitting: false,
  outputOptions: { entryFileNames: '[name].js' },
  deps: { neverBundle: [deepseekExternal, /^node:/, 'zod'] },
}

export default defineConfig([
  {
    name: `${pkg.name}/host`,
    entry: { index: 'src/index.ts', 'worker-runtime': 'src/workers/preset-runtime.ts' },
    outDir: 'lib',
    ...esm,
  },
  {
    name: `${pkg.name}/typert-host`,
    entry: { 'typert.host': 'src/typert-host.ts' },
    outDir: 'lib',
    ...esm,
  },
  {
    name: `${pkg.name}/remote-client`,
    entry: { 'typert.remote-client': 'src/remote.ts' },
    outDir: 'lib',
    format: ['esm'],
    platform: 'browser',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: false,
    clean: false,
    splitting: false,
    outputOptions: { entryFileNames: '[name].js' },
    deps: { neverBundle: [deepseekExternal] },
  },
  {
    name: `${pkg.name}/client`,
    copy: { from: 'src/client/board/assets/*.svg', to: 'lib/assets' },
    entry: { client: 'src/client/index.tsx' },
    outDir: 'lib',
    format: ['cjs'],
    platform: 'browser',
    target: 'es2024',
    fixedExtension: false,
    dts: false,
    sourcemap: false,
    clean: false,
    splitting: false,
    plugins: [yamlBrowser],
    // DSH Web 只注入 dsh.client.inject 中的包；Zod 必须内联进 closure。
    deps: {
      neverBundle: [...clientInject, /^react($|\/)/, /^react-dom($|\/)/],
      alwaysBundle: ['@deepseek-ai/dsh-util-workspace-path', /^(zod|yaml)($|\/)/, /^@fullcalendar\//, /^@full-ui\//, /^temporal-polyfill($|\/)/],
      onlyBundle: ['@deepseek-ai/dsh-util-workspace-path', /^(zod|yaml)($|\/)/, /^@fullcalendar\//, /^@full-ui\//, /^temporal-/],
    },
    outputOptions: {
      entryFileNames: 'client.js',
      banner: `window.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, meta: () => ({ stylesheets: { ${stylesheets} } }), factory: (require) => {`,
      intro: 'var module = { exports: {} }; var exports = module.exports;',
      footer: 'return module.exports; } });',
    },
  },
])
