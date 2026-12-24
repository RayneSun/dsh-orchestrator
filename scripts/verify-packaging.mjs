import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validateTypertManifest } from '@deepseek-ai/dsh-typert-loader'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))

function fail(message) {
  throw new Error(message)
}

function read(relative) {
  const path = join(root, relative)
  if (!existsSync(path)) fail(`missing packaged build artifact: ${relative}`)
  return readFileSync(path, 'utf8')
}

const requiredExports = [
  ['.', './lib/index.js'],
  ['./icon', './assets/icon.svg'],
  ['./client', './lib/client.js'],
  ['./typert', './lib/typert.host.js'],
  ['./remote', './lib/typert.remote-client.js'],
  ['./worker-runtime', './lib/worker-runtime.js'],
]
for (const [key, expected] of requiredExports) {
  const actual = pkg.exports?.[key]
  if (actual !== expected) fail(`exports[${key}] must point to ${expected}, got ${String(actual)}`)
  read(expected.replace(/^\.\//, ''))
}

for (const forbiddenDependency of [
  '@changfenhuang/dsh-genui',
  '@deepseek-ai/dsh-tools',
  '@milkuovo/dsh-computer-use',
  '@wxg-prc-cpg/browser-skill-dsh-plugin',
  '@zhengjunyao/dsh-qqmail',
]) {
  if (pkg.dependencies?.[forbiddenDependency]) {
    fail(`removed or host-owned dependency is still declared: ${forbiddenDependency}`)
  }
}
for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
  if (pkg[field]?.['@cmjt/dsh-personal-memory']) fail(`${field} still declares the removed personal memory package`)
  if (pkg[field]?.['@cmjt/dsh-hippocampus']) fail(`${field} declares the standalone Hippocampus package`)
}
const corePackage = '@cmjt/dsh-interaction-core'
if (pkg.peerDependencies?.[corePackage] !== '^0.3.0' || pkg.peerDependenciesMeta?.[corePackage]?.optional
  || pkg.dependencies?.[corePackage] || pkg.optionalDependencies?.[corePackage]
  || !pkg.dsh.client.inject.includes(corePackage)) {
  fail('Interaction Core ^0.3.0 must be a required peer and be injected into the Web client')
}
const coreTarball = `${pkg.publishConfig.registry}${corePackage}/-/dsh-interaction-core-0.3.0.tgz`
if (!['0.3.0', coreTarball].includes(pkg.devDependencies?.[corePackage])) {
  fail('Development must use Interaction Core 0.3.0')
}

const client = read('lib/client.js').trimStart()
if (!client.startsWith('window.__ModuleLoader__.load({')) fail('client artifact is not a ModuleLoader closure')
const clientId = client.match(/^window\.__ModuleLoader__\.load\(\{\s*id:\s*(["'])([^"']+)\1\s*,/)?.[2]
if (clientId !== pkg.name) fail(`client module id must be ${pkg.name}, got ${String(clientId)}`)
if (!client.includes('meta: () => ({ stylesheets:') || !client.includes('orchestrator.css')) fail('client needs stylesheet metadata')
if (!client.includes('exports.apply = apply')) fail('client closure does not export apply')
if (!client.includes('require("react")') && !client.includes("require('react')")) fail('client must receive react from ModuleLoader')
if (/require\(["'](?:node:)?process["']\)/.test(client)) fail('client requires the Node process module')

const { TYPERT: host } = await import(new URL('../lib/typert.host.js', import.meta.url))
const { TYPERT_REMOTE: remote } = await import(new URL('../lib/typert.remote-client.js', import.meta.url))
validateTypertManifest(pkg.name, host)
if (host?.face !== 'host') fail('host typert face missing')
const expectedIds = ['leadBinding', 'openLead', 'snapshot', 'archiveConversation', 'setScheduleStatus', 'checkWorkerTools', 'capabilityCatalog']
  .map(method => `${pkg.name}#orchestrator/${method}`).sort()
for (const [label, manifest, descriptors] of [
  ['host', host, host?.invocations],
  ['remote', remote, remote?.descriptors],
]) {
  if (manifest?.package !== pkg.name) fail(`${label} typert package must be ${pkg.name}, got ${String(manifest?.package)}`)
  const ids = descriptors?.map(descriptor => descriptor.id).sort()
  if (JSON.stringify(ids) !== JSON.stringify(expectedIds)) fail(`${label} strict remote descriptor ids must be ${expectedIds.join(', ')}`)
}

const bundleRows = [...read('cordis.patch.yml').matchAll(/^\s*- id: ([^\s]+)\r?\n\s+name: (["'])([^"'\r\n]+)\2[ \t]*$/gm)]
const orchestratorRows = bundleRows.filter(([, id]) => id === 'may-dsh-orchestrator')
if (orchestratorRows.length !== 1 || orchestratorRows[0][3] !== pkg.name) {
  fail(`bundle row may-dsh-orchestrator must reference ${pkg.name} exactly once`)
}
if (bundleRows.some(([, , , name]) => name === corePackage || name === '@changfenhuang/dsh-genui')) {
  fail('the Orchestrator bundle must leave Interaction Core activation to its companion plugin')
}
if (bundleRows.some(([, id, , name]) => id === 'dsh-personal-memory' || name === '@cmjt/dsh-personal-memory')) {
  fail('the Orchestrator bundle still activates the removed personal memory package')
}

const [report] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--json'], {
  cwd: root,
  encoding: 'utf8',
}))
const packed = new Set((report?.files ?? []).map(file => file.path))
if (pkg.exports['./locale/*.json'] !== './locale/*.json' || JSON.parse(read('locale/en.json')).meta?.title !== 'Navi') {
  fail('DSH plugin title must be available through the locale export')
}
if (pkg.icon !== pkg.exports['./icon']) fail('plugin manifest and icon export must use the same artwork')
const mark = read('assets/lead-mark.svg').match(/<path [^>]*d="([^"]+)"/)?.[1]
for (const path of ['assets/icon.svg', 'assets/lead-mark.svg']) {
  const svg = read(path)
  if (!mark || !svg.includes(`d="${mark}"`) || !svg.includes('fill-rule="evenodd"')) fail(`invalid lead mark: ${path}`)
  if (!packed.has(path) || !client.includes(Buffer.from(svg).toString('base64'))) fail(`missing or stale lead artwork: ${path}`)
}
for (const [, icon] of read('src/client/styles.css').matchAll(/url\(\.\/board\/assets\/([\w-]+\.svg)\)/g)) {
  const path = 'lib/assets/' + icon
  if (!packed.has(path) || !client.includes(`plugins/${pkg.name}/assets/${icon}`)) fail(`missing board icon: ${icon}`)
  if (!readFileSync(join(root, path)).equals(readFileSync(join(root, 'src/client/board/assets', icon)))) {
    fail(`board icon differs from its design asset: ${icon}`)
  }
}
for (const required of [
  'package.json',
  'locale/en.json',
  'locale/zh.json',
  'cordis.patch.yml',
  'README.md',
  'LICENSE',
  'lib/index.js',
  'lib/client.js',
  'lib/typert.host.js',
  'lib/typert.remote-client.js',
  'lib/worker-runtime.js',
  'prompts/lead.md',
  'prompts/worker.md',
  'prompts/memory.md',
  'prompts/personal.default.md',
  'prompts/daydream.md',
  'prompts/declutter.md',
  'skills/hippocampus-memory/SKILL.md',
  'skills/hippocampus-memory/references/memory.md',
  'skills/hippocampus-memory/references/maintenance.md',
  'docs/vendor/fullcalendar/LICENSE.md',
  'docs/vendor/temporal-polyfill/LICENSE',
]) {
  if (!packed.has(required)) fail(`npm pack output omits ${required}`)
}
for (const forbidden of packed) {
  if (forbidden.endsWith('.map')) fail(`npm pack output leaks a source map: ${forbidden}`)
  if (forbidden.startsWith('lib/vendor/')) fail(`npm pack output contains removed vendored dependency: ${forbidden}`)
  if (forbidden.startsWith('src/') || forbidden.startsWith('tests/') || forbidden.startsWith('node_modules/')) {
    fail(`npm pack output leaks development path ${forbidden}`)
  }
}

for (const file of packed) {
  if (file.endsWith('.js') || file === 'cordis.patch.yml') {
    const content = read(file)
    if (content.includes('/Users/') || content.includes('New project 2')) {
      fail(`packaged file ${file} contains a local development path`)
    }
  }
}

console.log(`packaging ok: ${packed.size} files`)
