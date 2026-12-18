import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

await import('./build.mjs')
const root = fileURLToPath(new URL('../../dist/demo', import.meta.url))
const contentTypes = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
}
const server = createServer(async (request, response) => {
  try {
    const { pathname } = new URL(request.url, 'http://127.0.0.1')
    const file = resolve(root, '.' + decodeURIComponent(pathname === '/' ? '/index.html' : pathname))
    if (!file.startsWith(root + sep) || !(await stat(file)).isFile()) throw new Error('File not found')
    const type = pathname === '/api/ppt-outline-editor' ? contentTypes['.js'] : contentTypes[extname(file)]
    response.writeHead(200, { 'Content-Type': type ?? 'application/octet-stream', 'Cache-Control': 'no-store' })
    createReadStream(file).pipe(response)
  } catch {
    response.writeHead(404).end()
  }
})
server.listen(Number(process.env.DSH_DEMO_PORT ?? 4177), '127.0.0.1', () => {
  console.log(`http://127.0.0.1:${server.address().port}/`)
})
