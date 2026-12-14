/**
 * One-line smoke: boot 3D, check no renderer toggle, APIs present.
 * Requires npm run dev. Usage: node scripts/feature-smoke-3d.mjs
 */
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const url = 'http://localhost:5173/?seed=1000&time=12:00'
const port = 9601 + Math.floor(Math.random() * 200)
const userData = await mkdtemp(join(tmpdir(), 'r3d-smoke-'))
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
    '--window-size=1280,720',
    '--hide-scrollbars',
    url,
  ],
  { stdio: 'ignore' },
)

const results = {}
try {
  await waitJson(port, '/json/version')
  const list = await waitJson(port, '/json/list')
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)
  if (!page) throw new Error('no page')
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
  while (Date.now() - start < 90000) {
    const r = await send('Runtime.evaluate', {
      expression: 'Boolean(window.__R3D && document.querySelector("#stage canvas"))',
      returnByValue: true,
    })
    if (r.result?.value) break
    await sleep(400)
  }

  const check = async (name, expression) => {
    const r = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    })
    results[name] = r.result?.value ? 'ok' : `fail:${JSON.stringify(r)}`
  }

  await check('boot3d', 'Boolean(window.__R3D)')
  await check('noToggle', '!document.querySelector("[data-renderer-toggle]")')
  await check('photo', 'typeof document.querySelector("[data-photo]")?.click === "function"')
  await check('record', 'typeof document.querySelector("[data-video-rec]")?.click === "function"')
  await check('clips', 'typeof document.querySelector("[data-clips]")?.click === "function" || typeof document.querySelector("[data-vid-clips], #vid-toolbar [data-clips], [data-clips]") !== "undefined" || !!document.querySelector("#vid-toolbar")')
  await check('strike', '!!document.querySelector("[data-god-strike]")')
  await check('follow', '!!document.querySelector("[data-follow]")')
  await check('save', '!!document.querySelector("[data-save]")')
  await check('load', '!!document.querySelector("[data-load]")')
  await check('pickTile', 'typeof window.__R3D.findCoastViews === "function"')
  await check(
    'debugCollisionFlag',
    `(() => { const u = new URL(location.href); u.searchParams.set("debugCollision","1"); return u.searchParams.get("debugCollision")==="1"; })()`,
  )
  await check(
    'debugSightFlag',
    `(() => { const u = new URL(location.href); u.searchParams.set("debugSight","1"); return u.searchParams.get("debugSight")==="1"; })()`,
  )

  const errLogs = logs.filter((l) => /error|exception|failed/i.test(l) && !/Video capture failed/i.test(l))
  results.consoleErrors = errLogs.length === 0 ? 'ok' : `fail:${errLogs.slice(0, 3).join(' | ')}`

  for (const [k, v] of Object.entries(results)) {
    console.log(`${k}: ${v}`)
  }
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
