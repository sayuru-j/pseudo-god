/**
 * Screenshot ?debugSight=1 at seed 1000.
 * Requires `npm run dev` on :5173.
 * Usage: node scripts/sight-debug-shot.mjs
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const outDir = join(process.cwd(), 'art', 'sight-accept')
await mkdir(outDir, { recursive: true })

const url = 'http://localhost:5173/?r=3d&seed=1000&time=12:00&debugSight=1'

const port = 9501 + Math.floor(Math.random() * 200)
const userData = await mkdtemp(join(tmpdir(), 'r3d-sight-'))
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

try {
  await waitJson(port, '/json/version')
  const list = await waitJson(port, '/json/list')
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) throw new Error('no page target')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve)
    ws.addEventListener('error', () => reject(new Error('ws error')))
  })

  let nextId = 0
  const pending = new Map()
  const logs = []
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

  const start = Date.now()
  let ready = false
  while (Date.now() - start < 90000) {
    const r = await send('Runtime.evaluate', {
      expression: 'Boolean(window.__R3D && document.querySelector("#stage canvas"))',
      returnByValue: true,
    })
    if (r.result?.value) {
      ready = true
      break
    }
    await sleep(500)
  }
  if (!ready) throw new Error(`boot failed\n${logs.join('\n')}`)

  // Pause near spawn so the yellow sight disc is readable.
  await send('Runtime.evaluate', {
    expression:
      'window.__R3D.applyView({ overview: false, baseRatio: 0.55, orbit: false, freezeTime: true, timeMode: "manual", dayProgress: 0 })',
    returnByValue: true,
  })
  await sleep(4500)

  const shot = await send('Page.captureScreenshot', { format: 'png' })
  const out = join(outDir, '01-debugSight.png')
  await writeFile(out, Buffer.from(shot.data, 'base64'))
  console.log('wrote', out)
  console.log(
    'sight logs:',
    logs.filter((l) => /sight/i.test(l)).slice(-8),
  )
  ws.close()
} finally {
  proc.kill()
  await rm(userData, { recursive: true, force: true }).catch(() => {})
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

async function waitJson(port, path) {
  const start = Date.now()
  while (Date.now() - start < 25000) {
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
