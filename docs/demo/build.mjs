import { createHash } from 'node:crypto'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const source = dirname(fileURLToPath(import.meta.url))
const root = resolve(source, '../..')
const core = resolve(process.env.DSH_DEMO_CORE ?? join(root, '../dsh-interaction-core'))
const ppt = resolve(process.env.DSH_DEMO_PPT ?? join(root, '../dsh-ppt-workflow'))
const output = join(root, 'dist/demo')
const requirePpt = createRequire(join(ppt, 'package.json'))
const { build } = requirePpt('esbuild')
const { buildOutlineEditor } = await import(pathToFileURL(join(ppt, 'scripts/build-outline-editor.mjs')).href)
const sdk = dirname(requirePpt.resolve('@deepseek-ai/dsh-client-ui-primitives/client'))
function themeDirectory() {
  if (process.env.DSH_DEMO_THEME) return resolve(process.env.DSH_DEMO_THEME)
  try { return dirname(requirePpt.resolve('@deepseek-ai/dsh-client-ui-theme/package.json')) }
  catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    throw new Error('找不到 DSH Web 主题。请用 DSH_DEMO_THEME 指向与 PPT Workflow 的 Web 组件库同版本的主题包。')
  }
}
const theme = themeDirectory()
const readPackage = async dir => JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
const [pkg, sdkPackage, themePackage] = await Promise.all([readPackage(root), readPackage(dirname(sdk)), readPackage(theme)])
if (sdkPackage.version !== themePackage.version) {
  throw new Error(`Demo 主题和界面组件应使用同一个 DSH 版本。界面组件版本为 ${sdkPackage.version}`)
}

const { editor, version: editorVersion } = await buildOutlineEditor()
const definitions = (await readFile(join(sdk, 'client.js'), 'utf8'))
  .replaceAll('window.__ModuleLoader__.load(', 'register(')
  .replace(/^\/\/# sourceMappingURL=.*$/mu, '')

// Mount the actual DSH UI primitives with the same shared React used by Board, Core, and PPT.
const primitives = `
  const modules = new Map(Object.entries({
    react: () => require('react'),
    'react/jsx-runtime': () => require('react/jsx-runtime'),
    'react-dom': () => require('react-dom'),
    '@deepseek-ai/dsh-client-store': () => ({
      createSnapshotStore() { throw new Error('The demo has no DSH host store') },
    }),
  }))
  function register({ chunk = 'primitives', factory, meta }) {
    modules.set(chunk, () => {
      const result = factory(name => {
        const load = modules.get(name.replace(/^\\.\\//, ''))
        if (!load) throw new Error('Missing DSH module ' + name)
        return load()
      })
      modules.set(chunk, () => result)
      const context = { asset: value => './sdk-assets/' + value.split('/assets/').at(-1) }
      for (const sheet of Object.values(meta?.()?.stylesheets ?? {})) {
        const style = document.createElement('style')
        style.textContent = sheet.text(context)
        document.head.append(style)
      }
      return result
    })
  }
  ${definitions}
  module.exports = modules.get('primitives')()
`
const { metafile } = await build({
  entryPoints: [join(source, 'main.tsx')],
  outfile: join(output, 'demo.js'),
  absWorkingDir: root,
  bundle: true, metafile: true, platform: 'browser', format: 'esm', target: 'es2024',
  jsx: 'automatic', minify: true, legalComments: 'inline',
  tsconfigRaw: { compilerOptions: { jsx: 'react-jsx' } },
  loader: { '.woff': 'file', '.woff2': 'file', '.ttf': 'file', '.svg': 'file' },
  define: {
    'process.env.NODE_ENV': '"production"',
    PPT_OUTLINE_EDITOR_VERSION: JSON.stringify(editorVersion),
    ORCHESTRATOR_DEMO_VERSION: JSON.stringify(pkg.version),
  },
  alias: {
    '@demo-core': core,
    '@demo-ppt': ppt,
    '@demo-theme': join(theme, 'src/client'),
    react: join(root, 'node_modules/react'),
    'react-dom': join(root, 'node_modules/react-dom'),
  },
  plugins: [{
    name: 'dsh-demo',
    setup(bundle) {
      bundle.onResolve({ filter: /^@deepseek-ai\/dsh-client-ui-primitives(\/client)?$/ },
        () => ({ path: 'primitives', namespace: 'dsh-demo' }))
      bundle.onLoad({ filter: /.*/, namespace: 'dsh-demo' },
        () => ({ contents: primitives, resolveDir: root }))
    },
  }],
})
await mkdir(join(output, 'api'), { recursive: true })
await Promise.all([
  cp(join(sdk, 'assets'), join(output, 'sdk-assets'), { recursive: true }),
  writeFile(join(output, 'api/ppt-outline-editor'), editor.contents),
])
const bundled = Object.values(metafile.outputs).find(file => file.entryPoint)
const hash = createHash('sha256')
for (const name of Object.keys(metafile.outputs).sort()) hash.update(await readFile(join(root, name)))
hash.update(editor.contents)
const buildId = hash.digest('hex').slice(0, 8)
const html = await readFile(join(source, 'index.html'), 'utf8')
const icon = Object.keys(metafile.outputs).find(file => metafile.outputs[file].inputs['assets/icon.svg'])
if (!icon) throw new Error('缺少主控图标')
await writeFile(join(output, 'index.html'), html.replaceAll('{{build}}', buildId).replace('{{icon}}', icon.split('/').at(-1)))
console.log(`Demo 已构建 ${output} (${buildId}，${bundled.bytes} bytes)`)
