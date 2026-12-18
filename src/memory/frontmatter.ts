export type EntryMetadata = { name: string; description: string; whenToUse?: string }

export function parseEntry(text: string): { metadata: EntryMetadata; body: string } | undefined {
  const lines = text.replace(/^\uFEFF/u, '').split(/\r?\n/u)
  if (lines[0]?.trimEnd() !== '---') return
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === '---')
  if (end < 0) return

  const fields = new Map<string, string>()
  for (const line of lines.slice(1, end)) {
    const field = /^\s*(name|description|whenToUse)\s*:\s*(.*?)\s*$/u.exec(line)
    if (!field || fields.has(field[1])) continue
    const value = field[2].replace(/^(['"])(.*)\1$/u, '$2').trim()
    if (value) fields.set(field[1], value)
  }
  const name = fields.get('name')
  const description = fields.get('description')
  const whenToUse = fields.get('whenToUse')
  if (!name || !description) return
  return {
    metadata: { name, description, ...(whenToUse ? { whenToUse } : {}) },
    body: lines.slice(end + 1).join('\n').trim(),
  }
}
