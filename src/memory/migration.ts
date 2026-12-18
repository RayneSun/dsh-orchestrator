import { constants } from 'node:fs'
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

export async function prepareMemoryRoot(profile: string, configured?: string): Promise<string> {
  const profileRoot = await realpath(profile)
  const pluginData = join(profileRoot, 'data', 'dsh-orchestrator')
  const custom = configured?.trim()
  if (custom) {
    const path = custom.startsWith('~/') ? resolve(homedir(), custom.slice(2)) : custom
    if (!isAbsolute(path)) throw new Error('memoryDir 须为绝对路径或以 ~/ 开头。')
    const candidate = resolve(path)
    if (contains(candidate, profileRoot)) throw new Error('memoryDir 须指向独立的记忆目录。')
    await mkdir(candidate, { recursive: true, mode: 0o700 })
    const actual = await realpath(candidate)
    if (contains(actual, profileRoot)) throw new Error('memoryDir 须指向独立的记忆目录。')
    return ensureLayout(actual)
  }

  const root = join(pluginData, 'hippocampus')
  for (const path of [join(profileRoot, 'data'), pluginData, root]) await ensureDirectory(path)
  const previous = join(pluginData, 'memory')
  const importedStandalone = await info(join(pluginData, '.hippocampus-migrated'))
  if (await info(previous)) await migrate(previous, root, join(pluginData, '.hippocampus-layout-migrated'))
  else if (!importedStandalone) await migrate(join(profileRoot, 'data', 'dsh-hippocampus'), root, join(pluginData, '.hippocampus-layout-migrated'))
  return ensureLayout(root)
}

async function ensureLayout(root: string): Promise<string> {
  for (const directory of ['memory', 'skills']) await ensureDirectory(join(root, directory))
  return root
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`)
}

function info(path: string) {
  return lstat(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
    return undefined
  })
}

async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
  if (!(await lstat(path)).isDirectory()) throw new Error(`记忆目录冲突：${path}`)
}

async function migrate(source: string, target: string, marker: string): Promise<void> {
  const receipt = await info(marker)
  if (receipt?.isFile()) return
  if (receipt) throw new Error('长期记忆迁移标记冲突。')
  const previous = await info(source)
  if (!previous) return
  if (!previous.isDirectory()) throw new Error('旧默认记忆目录必须是实际目录；自定义路径请配置 memoryDir。')

  const directories: string[] = []
  const missing: Array<{ source: string; target: string }> = []
  const hasPersona = await info(join(source, 'persona.md'))
  const preflight = async (prefix: string) => {
    for (const entry of await readdir(join(source, prefix), { withFileTypes: true })) {
      const path = join(prefix, entry.name)
      const targetPath = entry.isFile() && path === 'personal.md' && !hasPersona ? 'persona.md' : path
      const destination = join(target, targetPath)
      const existing = await info(destination)
      if (entry.isDirectory() && (!existing || existing.isDirectory())) {
        if (!existing) directories.push(path)
        await preflight(path)
      } else if (entry.isFile() && !existing) {
        missing.push({ source: path, target: targetPath })
      } else if (!entry.isFile() || !existing?.isFile() ||
        !(await readFile(join(source, path))).equals(await readFile(destination))) {
        throw new Error(`旧记忆与目标目录存在冲突：${path}。请先核对两个目录。`)
      }
    }
  }
  await preflight('')
  for (const directory of directories) await ensureDirectory(join(target, directory))
  for (const path of missing) {
    const destination = join(target, path.target)
    const original = join(source, path.source)
    if (await realpath(dirname(destination)) !== dirname(destination)) throw new Error(`记忆目录冲突：${path.target}`)
    const staging = await mkdtemp(join(dirname(destination), '.hippocampus-copy-'))
    const staged = join(staging, 'entry')
    try {
      await copyFile(original, staged, constants.COPYFILE_EXCL)
      await link(staged, destination)
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        !(await lstat(destination)).isFile() ||
        !(await readFile(original)).equals(await readFile(destination))) throw error
    } finally { await rm(staging, { recursive: true, force: true }) }
  }
  await writeFile(marker, 'dsh-hippocampus\n', { flag: 'wx', mode: 0o600 }).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'EEXIST') throw error
  })
}
