import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { parseModuleYaml, type CapabilityModule } from './modules.ts'

type Profile = { dir: string; startedBundles: readonly string[] }
type Packages = {
  packageOf(name: string, parentURL: string): { name: string; dir: string; manifest: {
    dsh?: { orchestrator?: { module?: unknown } }
  } } | undefined
}
type PluginManager = {
  listBundles(): Promise<readonly { name: string; enabled: boolean; availability: string; error?: unknown }[]>
}

const maxModuleBytes = 256 * 1024

async function selectedBundles(host: Context, profile: Profile, reloaded: boolean): Promise<readonly string[]> {
  if (!reloaded) return profile.startedBundles
  const manager = host.get('pluginManager') as PluginManager | undefined
  if (manager) return (await manager.listBundles())
    .filter(bundle => bundle.enabled && bundle.availability !== 'missing' && !bundle.error).map(bundle => bundle.name)
  const manifest = JSON.parse(await readFile(join(profile.dir, 'package.json'), 'utf8'))
  const bundles: unknown = manifest.dsh?.profile?.bundles
  return Array.isArray(bundles) ? bundles.filter((name): name is string => typeof name === 'string') : []
}

async function readModule(packageDir: string, entry: unknown, name: string): Promise<CapabilityModule> {
  if (typeof entry !== 'string' || !entry || isAbsolute(entry)) throw new Error('dsh.orchestrator.module must be a relative path')
  const root = await realpath(packageDir)
  const file = await realpath(resolve(root, entry))
  const path = relative(root, file)
  if (!path || path === '..' || path.startsWith(`..${sep}`) || isAbsolute(path)) {
    throw new Error('dsh.orchestrator.module resolves outside its package')
  }
  const info = await stat(file)
  if (!info.isFile() || info.size > maxModuleBytes) throw new Error('invalid module file or module file too large')
  const module = parseModuleYaml(await readFile(file, 'utf8'))
  if (module.name !== name) throw new Error('module name must match the bundle package name')
  return module
}

export async function discoverBundleModules(host: Context, reloaded = false): Promise<CapabilityModule[]> {
  const profile = host.get('profileContext') as Profile | undefined
  const packages = host.get('pluginPackages') as Packages | undefined
  if (!profile || !packages) return []
  const anchor = pathToFileURL(join(profile.dir, 'package.json')).href
  const names = await selectedBundles(host, profile, reloaded)
  const modules = await Promise.all([...new Set(names)].map(async name => {
    try {
      const pkg = packages.packageOf(name, anchor)
      const entry = pkg?.manifest.dsh?.orchestrator?.module
      if (entry === undefined || pkg.name !== name) return
      return await readModule(pkg.dir, entry, name)
    } catch (error) {
      host.logger.warn(`orchestrator: ignoring capability module from ${name}: ${String(error)}`)
    }
  }))
  return modules.filter((module): module is CapabilityModule => !!module)
}
