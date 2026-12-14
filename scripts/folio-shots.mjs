/**
 * Capture seed-69 day/dusk/night/dawn/overview screenshots + fps sample.
 * Requires `npm run dev` on :5173.
 * Usage: node scripts/folio-shots.mjs
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const url = 'http://localhost:5173/?r=3d&seed=69'
const port = 9344
const userData = await mkdtemp(join(tmpdir(), 'r3d-folio-'))
const outDir = join(process.cwd(), 'art', 'folio-match')
await mkdir(outDir, { recursive: true })

const proc = spawn(
  chrome,
  [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userData}`,
    '--headless=new',
    '--use-angle=d3d11',
    '--enable-gpu',
    '--ignore-gpu-blocklist',
    '--disable-gpu-sandbox',
    '--enable-unsafe-webgpu',
    '--window-size=1600,900',
    '--hide-scrollbars',
    url,
  ],
  { stdio: 'ignore' },
)

const logs = []
let ws

try {
  await waitJson('/json/version')
  const list = await waitJson('/json/list')
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) throw new Error('no page target')
  ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('ws error')))
  })

  let nextId = 0
  const pending = new Map()
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.method === 'Runtime.consoleAPICalled') {
      logs.push(
        (msg.params.args ?? []).map((a) => a.value ?? a.description ?? a.type).join(' '),
      )
    }
    if (msg.id && pending.has(msg.id)) {
      const slot = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) slot.reject(new Error(JSON.stringify(msg.error)))
      else slot.resolve(msg.result)
    }
  })

  const send = (method, params = {}) => {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject })
      ws.send(JSON.stringify({ id, method, params }))
    })
  }

  await send('Runtime.enable')
  await send('Page.enable')

  const ready = await poll(send, 'Boolean(window.__R3D && document.querySelector("#stage canvas"))', 60000)
  if (!ready) throw new Error(`boot failed\n${logs.join('\n')}`)

  await sleep(5000)
  await evalValue(send, 'window.__R3D.applyView({ baseRatio: 0.6, overview: false, orbit: false })')
  await sleep(1500)

  const shots = [
    ['day', { timeMode: 'day' }],
    ['dusk', { timeMode: 'dusk' }],
    ['night', { timeMode: 'night' }],
    ['dawn', { timeMode: 'dawn' }],
  ]

  for (const [name, patch] of shots) {
    await evalValue(send, `window.__R3D.applyView(${JSON.stringify(patch)})`)
    await sleep(2000)
    await capture(send, join(outDir, `${name}.png`))
    console.log('shot', name)
  }

  await evalValue(send, 'window.__R3D.applyView({ timeMode: "day", overview: true })')
  await sleep(2000)
  await capture(send, join(outDir, 'overview.png'))
  console.log('shot overview')

  await evalValue(send, 'window.__R3D.applyView({ overview: false, timeMode: "day" })')
  await sleep(2500)
  const stats = await evalValue(send, 'window.__R3D.getStats()')
  const scene = await evalValue(send, 'window.__R3D.debugScene()')
  const report = { stats, scene, logs: logs.slice(-20) }
  await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify(report, null, 2))
} finally {
  try {
    ws?.close()
  } catch {
    /* */
  }
  proc.kill()
  await rm(userData, { recursive: true, force: true })
}

async function capture(send, path) {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const buf = Buffer.from(shot.data, 'base64')
  await writeFile(path, buf)
}

async function evalValue(send, expression) {
  const r = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
  })
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails))
  return r.result?.value
}

async function poll(send, expression, timeoutMs) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const v = await evalValue(send, expression)
    if (v) return true
    await sleep(500)
  }
  return false
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitJson(path) {
  const start = Date.now()
  while (Date.now() - start < 20000) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`)
      if (res.ok) return res.json()
    } catch {
      /* */
    }
    await sleep(250)
  }
  throw new Error(`timeout ${path}`)
}
