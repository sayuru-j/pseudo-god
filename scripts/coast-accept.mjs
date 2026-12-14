/**
 * Coast follow-up acceptance: seed 1000, ?time=12:00.
 * Requires `npm run dev` on :5173.
 * Usage: node scripts/coast-accept.mjs
 */
import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'
const outDir = join(process.cwd(), 'art', 'coast-accept')
await mkdir(outDir, { recursive: true })

const base = 'http://localhost:5173/?r=3d&seed=1000&time=12:00'
const debugUrl = 'http://localhost:5173/?r=3d&seed=1000&time=12:00&debugWater=1'

async function withPage(url, fn) {
  const port = 9345 + Math.floor(Math.random() * 200)
  const userData = await mkdtemp(join(tmpdir(), 'r3d-coast-'))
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
    await waitJson(port, '/json/version')
    const list = await waitJson(port, '/json/list')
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
    const ready = await poll(
      send,
      'Boolean(window.__R3D && document.querySelector("#stage canvas"))',
      90000,
    )
    if (!ready) throw new Error(`boot failed\n${logs.join('\n')}`)
    await sleep(6000)
    return await fn(send, logs)
  } finally {
    try {
      ws?.close()
    } catch {
      /* */
    }
    proc.kill()
    await rm(userData, { recursive: true, force: true }).catch(() => {})
  }
}

async function capture(send, path) {
  const shot = await send('Page.captureScreenshot', { format: 'png' })
  await writeFile(path, Buffer.from(shot.data, 'base64'))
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
    if (await evalValue(send, expression)) return true
    await sleep(500)
  }
  return false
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

const report = { logs: [] }

await withPage(base, async (send, logs) => {
  report.logs.push(...logs)
  await evalValue(
    send,
    'window.__R3D.applyView({ overview: true, baseRatio: 0.35, orbit: false })',
  )
  await sleep(2500)
  await capture(send, join(outDir, '01-wide.png'))
  console.log('shot wide')

  const views = await evalValue(send, 'window.__R3D.findCoastViews()')
  console.log('views', JSON.stringify(views))
  report.views = views

  await evalValue(send, 'window.__R3D.applyView({ overview: false, baseRatio: 0.85 })')
  if (views?.shore) {
    await evalValue(send, `window.__R3D.focusAt(${views.shore.x}, ${views.shore.z})`)
    await sleep(2000)
    await capture(send, join(outDir, '02-shore.png'))
    console.log('shot shore')
  }

  if (views?.pond) {
    await evalValue(send, `window.__R3D.focusAt(${views.pond.x}, ${views.pond.z})`)
    await sleep(2000)
    await capture(send, join(outDir, '03-pond.png'))
    console.log('shot pond')
  }

  if (views?.edge) {
    await evalValue(send, 'window.__R3D.applyView({ overview: false, baseRatio: 0.45 })')
    await evalValue(send, `window.__R3D.focusAt(${views.edge.x}, ${views.edge.z})`)
    await sleep(2000)
    await capture(send, join(outDir, '04-map-edge.png'))
    console.log('shot map-edge')
  }

  report.consoleTail = logs.slice(-30)
})

// Fresh boot for debugWater (shader flag is read at construct time).
await withPage(debugUrl, async (send, logs) => {
  report.logs.push(...logs)
  const views = await evalValue(send, 'window.__R3D.findCoastViews()')
  await evalValue(send, 'window.__R3D.applyView({ overview: false, baseRatio: 0.75 })')
  if (views?.pond) {
    await evalValue(send, `window.__R3D.focusAt(${views.pond.x}, ${views.pond.z})`)
  } else if (views?.shore) {
    await evalValue(send, `window.__R3D.focusAt(${views.shore.x}, ${views.shore.z})`)
  }
  await sleep(2500)
  await capture(send, join(outDir, '05-debugWater.png'))
  console.log('shot debugWater')
  report.debugLogs = logs.filter((l) => /water|shore|rock|time lock/i.test(l)).slice(-20)
})

await writeFile(join(outDir, 'report.json'), JSON.stringify(report, null, 2))
console.log(JSON.stringify(report, null, 2))
