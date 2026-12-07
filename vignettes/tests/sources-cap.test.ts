import { expect, test } from 'claude-code/testing'

// At most 8 SendUserFile sources, in listed order, in both hook paths.
const MAX = 8
const BOUND = 64 // MAX_SOURCE_SCAN in hooks/register.tsx: entries visited, qualifying or not
const files = (dir: string) => Array.from({ length: 12 }, (_, i) => `/${dir}/p${i}.jpg`)
const stdins: unknown[] = []
const settle = () => new Promise(r => setTimeout(r, 150))

function host(on: any, loaded: string[], now: () => unknown = () => ({ value: 1_800_000_000_000 }), result: unknown = { ok: true }, store?: Map<string, unknown>) {
  on('process.run', (_: unknown, e: any) => {
    loaded.push(e.argv[4]) // the converter's $1: the source path
    stdins.push(e.init?.stdin) // the run options (stdin = the piped image data)
    return { value: { exitCode: 1, stdout: '', stderr: '' } }
  })
  on('command.register', (_: unknown, e: any) => ({ value: { command: e.name } }))
  on('session.start', (_: unknown, e: any) => ({ cwd: e.cwd }))
  on('clock.now', now as never)
  on('env.get', () => ({ value: undefined }))
  on('state.get', (_: unknown, e: any) => ({ value: store?.has(e.key) ? { isSet: true, value: store.get(e.key), version: 1 } : { isSet: false } }) as never)
  on('state.set', (_: unknown, e: any) => (store?.set(e.key, e.value), { value: { isSet: true, version: 1 } }) as never)
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.render', () => ({ type: 'Text', children: ['ENGINE'] }) as never)
  on('tool.call', () => ({ result }))
}

test('tool.call: more than 8 SendUserFile files start exactly 8 loads, the first 8 in order', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const list = files('call')
  await $.tool.call({ tool: 'SendUserFile', files: list } as never)
  await settle()
  expect(loaded).toHaveLength(MAX)
  expect([...loaded].sort()).toEqual(list.slice(0, MAX).sort())
})

test('ToolResult render: more than 8 attachments start exactly 8 loads, the first 8 in order', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  const list = files('render')
  const props = { tool: 'SendUserFile', tool_use_id: 'u1', output: { attachments: list.map(path => ({ path, isImage: true })) }, isErrored: false }
  await $.ui.mount({ plugin: 'vignettes', component: 'ToolResult', requestId: 'r', props, surface: 'terminal' } as never)
  await settle()
  expect(loaded).toHaveLength(MAX)
  expect([...loaded].sort()).toEqual(list.slice(0, MAX).sort())
})

// scan bound: entries past index BOUND-1 are never visited, so an image there is never loaded; one at BOUND-1 is.
const junk = (n: number) => Array.from({ length: n }, (_, i) => `/junk/n${i}.txt`)
const tail = '/tail/last.jpg'

test('tool.call: an image after BOUND non-image files is never visited', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'SendUserFile', files: [...junk(BOUND), tail] } as never)
  await settle()
  expect(loaded).toHaveLength(0)
})

test('tool.call: an image after BOUND-1 non-image files is still visited', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await $.tool.call({ tool: 'SendUserFile', files: [...junk(BOUND - 1), tail] } as never)
  await settle()
  expect(loaded).toEqual([tail])
})

const mountAtts = ($: any, id: string, nonImages: number) => {
  const attachments = [...junk(nonImages).map(path => ({ path, isImage: false })), { path: tail, isImage: true }]
  const props = { tool: 'SendUserFile', tool_use_id: id, output: { attachments }, isErrored: false }
  return $.ui.mount({ plugin: 'vignettes', component: 'ToolResult', requestId: id, props, surface: 'terminal' } as never)
}

test('ToolResult render: an image attachment after BOUND non-image entries is never visited', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await mountAtts($, 'b0', BOUND)
  await settle()
  expect(loaded).toHaveLength(0)
})

test('ToolResult render: an image attachment after BOUND-1 non-image entries is still visited', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  await mountAtts($, 'b1', BOUND - 1)
  await settle()
  expect(loaded).toEqual([tail])
})

// srcs/pics/inputs are bounded (MAX_CACHE = 60 newest); an evicted image is reloaded, a recent one is not.
const shot = (i: number) => ({ tool: 'mcp__shots__take', tool_use_id: `u${i}` })
test('cache keeps the newest 60 images; the oldest is reloaded, a recent one is not', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded, undefined, [{ type: 'image', data: 'A'.repeat(200), mimeType: 'image/jpeg' }])
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 70; i++) await $.tool.call(shot(i) as never)
  await settle()
  expect(loaded).toHaveLength(70)
  await $.tool.call(shot(69) as never)
  await settle()
  expect(loaded).toHaveLength(70)
  await $.tool.call(shot(0) as never)
  await settle()
  expect(loaded).toHaveLength(71)
})

const IMG = [{ type: 'image', data: 'A'.repeat(200), mimeType: 'image/jpeg' }]

// boundary: exactly MAX_CACHE (60) distinct images stay cached; the 61st evicts only the oldest.
test('60 images are all kept, the 61st evicts exactly the oldest', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded, undefined, IMG)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 61; i++) await $.tool.call(shot(i) as never)
  await settle()
  expect(loaded).toHaveLength(61)
  await $.tool.call(shot(1) as never)
  await settle()
  expect(loaded).toHaveLength(61)
  await $.tool.call(shot(0) as never)
  await settle()
  expect(loaded).toHaveLength(62)
})

// srcs bound: the gallery pane rebuilds a source from srcs; an evicted source falls back to key/path only (no pixels data).
test('srcs is bounded: an evicted source no longer carries its image data into the converter', async ($, on) => {
  const loaded: string[] = []
  const store = new Map<string, unknown>()
  host(on, loaded, undefined, IMG, store)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  stdins.length = 0
  for (let i = 0; i < 70; i++) await $.tool.call(shot(i) as never)
  await settle()
  expect(typeof stdins[0]).toBe('string') // sanity: a first load pipes the image data on stdin
  const shotsKey = [...store.keys()].find(k => Array.isArray(store.get(k)))!
  const posKey = [...store.keys()].find(k => k !== shotsKey)!
  store.set(shotsKey, [{ key: 'u0#0', label: 'x', tool: 'mcp__shots__take', at: 1 }])
  store.set(posKey, 0)
  stdins.length = 0
  const props = { bodyColumns: 80 }
  await $.ui.mount({ plugin: 'vignettes', component: 'Pane', requestId: 'vignettes', props, surface: 'terminal' } as never)
  await settle()
  expect(stdins.length).toBeGreaterThan(0)
  expect(typeof stdins[0]).not.toBe('string')
})

// inputs bound: a SendUserFile ToolResult without attachments takes its files from the stored call input;
// once 60 newer calls evict that input, the render finds no source and passes through to the engine.
test('inputs is bounded: the oldest of 61 SendUserFile calls renders as the engine, a recent one draws', async ($, on) => {
  const loaded: string[] = []
  host(on, loaded)
  await $.session.start({ cwd: '/proj', surface: 'terminal', isInteractive: true })
  for (let i = 0; i < 61; i++) await $.tool.call({ tool: 'SendUserFile', tool_use_id: `f${i}`, files: [`/in/p${i}.jpg`] } as never)
  await settle()
  const mount = (id: string) =>
    $.ui.mount({ plugin: 'vignettes', component: 'ToolResult', requestId: id, props: { tool: 'SendUserFile', tool_use_id: id, output: {}, isErrored: false }, surface: 'terminal' } as never)
  const ENGINE = { type: 'Text', children: ['ENGINE'] }
  expect(await (await mount('f0')).drawn()).toMatchObject(ENGINE)
  expect(await (await mount('f60')).drawn()).not.toMatchObject(ENGINE)
})
