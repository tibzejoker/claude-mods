import { expect, mock, test } from 'claude-code/testing'

// A screenshot with a non-PNG mime goes to the external converter; capture the shell script it is handed.
test('the external converter script uses a private temp dir', async ($, on) => {
  mock.clock(on, { now: 1_800_000_000_000 })
  const argvs: string[][] = []
  on('process.run', (_, e) => {
    argvs.push([...e.argv])
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.env(on, {})
  on('state.get', () => ({ value: { isSet: false } }) as never)
  on('state.set', () => ({ value: { isSet: true, version: 1 } }) as never)
  on('ui.invalidate', () => ({ value: undefined }))
  on('tool.call', { tool: 'mcp__shots__take' }, () => ({
    result: [{ type: 'image', data: 'A'.repeat(200), mimeType: 'image/jpeg' }],
  }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__shots__take' })
  for (let i = 0; i < 20 && argvs.length === 0; i++) await new Promise(r => setTimeout(r, 10))

  await new Promise(r => setTimeout(r, 50)) // let the fire-and-forget state writes settle
  expect(argvs.length).toBeGreaterThan(0)
  const script = argvs[0]![2]!
  expect(argvs[0]!.slice(0, 2)).toEqual(['sh', '-c'])
  expect(script).toContain('mktemp -d')
  expect(script).not.toContain('vignette-$$')
})

// A SendUserFile attachment path with terminal escapes must not reach the gallery label.
test('labels from untrusted paths carry no control characters', async ($, on) => {
  mock.clock(on, { now: 1_800_000_000_000 })
  mock.env(on, {})
  const store = new Map<string, unknown>()
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('state.get', (_, e: any) => ({ value: store.has(e.key) ? { isSet: true, value: store.get(e.key), version: 1 } : { isSet: false } }) as never)
  on('state.set', (_, e: any) => (store.set(e.key, e.value), { value: { isSet: true, version: 1 } }) as never)
  on('ui.invalidate', () => ({ value: undefined }))
  on('tool.call', { tool: 'SendUserFile' }, () => ({ result: { attachments: [{ path: '/tmp/a\x1b[31mb\x07.png', isImage: true }] } }))
  on('tool.call', { tool: 'mcp__sh\x1b[2Jots__take' }, () => ({ result: [{ type: 'image', data: 'A'.repeat(200), mimeType: 'image/png' }] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'SendUserFile', files: ['/tmp/a.png'] } as never)
  await $.tool.call({ tool: 'mcp__sh\x1b[2Jots__take' } as never)
  await new Promise(r => setTimeout(r, 100))

  const shown = (([...store.values()].find(Array.isArray) ?? []) as { label: string; tool: string }[]).map(x => [x.label, x.tool])
  const saved = JSON.stringify(shown)
  expect(saved).toContain('ab.png'.replace('ab', 'a[31mb'))
  expect(saved).toContain('sh[2Jots')
  expect(saved).not.toMatch(/\\u001b|\\u0007/)
})

// The converter removes its private mktemp dir when killed (the engine's 30 s timeout sends TERM).
test('converter script traps EXIT and TERM to remove its temp dir', async ($, on) => {
  mock.clock(on, { now: 1_800_000_000_000 })
  const argvs: string[][] = []
  on('process.run', (_, e) => { argvs.push([...e.argv]); return { value: { exitCode: 1, stdout: '', stderr: '' } } })
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  mock.env(on, {})
  on('state.get', () => ({ value: { isSet: false } }) as never)
  on('state.set', () => ({ value: { isSet: true, version: 1 } }) as never)
  on('ui.invalidate', () => ({ value: undefined }))
  on('tool.call', { tool: 'mcp__shots__take' }, () => ({ result: [{ type: 'image', data: 'A'.repeat(200), mimeType: 'image/jpeg' }] }))
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'mcp__shots__take' })
  for (let i = 0; i < 20 && argvs.length === 0; i++) await new Promise(r => setTimeout(r, 10))
  const script = argvs[0]![2]!
  expect(script).toMatch(/trap '[^']*rm -rf "\$t"[^']*' EXIT/)
  expect(script).toContain('TERM')
})
