/**
 * Headless GPU sample of ?r=3d at zoom 1 and max zoom.
 * Usage: node scripts/bench-3d.mjs [url]
 */
import { spawn } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const url = process.argv[2] ?? 'http://localhost:5173/?r=3d&seed=69';
const port = 9333;
const userData = await mkdtemp(join(tmpdir(), 'r3d-bench-'));
const outDir = join(tmpdir(), 'r3d-shots');
await rm(outDir, { recursive: true, force: true });
const { mkdir } = await import('node:fs/promises');
await mkdir(outDir, { recursive: true });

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
    '--enable-features=Vulkan,UseSkiaRenderer',
    '--window-size=1600,900',
    '--hide-scrollbars',
    url,
  ],
  { stdio: 'ignore' },
);

const logs = [];
let ws;

try {
  const version = await waitJson('/json/version');
  const list = await waitJson('/json/list');
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('no page target');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('ws error')));
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.method === 'Runtime.consoleAPICalled') {
      const text = (msg.params.args ?? [])
        .map((a) => a.value ?? a.description ?? a.type)
        .join(' ');
      logs.push(text);
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      logs.push(`EXC ${d.text} ${d.exception?.description ?? ''}`);
    }
    if (msg.id && pending.has(msg.id)) {
      const slot = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) slot.reject(new Error(JSON.stringify(msg.error)));
      else slot.resolve(msg.result);
    }
  });

  const send = (method, params = {}) => {
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  await send('Runtime.enable');
  await send('Page.enable');

  const ready = await poll(
    send,
    'Boolean(window.__R3D && document.querySelector("#stage canvas"))',
    45000,
  );
  if (!ready) {
    const html = await evalValue(send, 'document.body.innerText.slice(0, 500)');
    throw new Error(`renderer did not boot\n${html}\n${logs.join('\n')}`);
  }

  await sleep(4000);
  await evalValue(send, 'window.__R3D.setZoom(1)');
  await sleep(2000);
  const zoom1 = await evalValue(send, 'window.__R3D.getStats()');
  const sceneInfo = await evalValue(
    send,
    `(() => {
      const r = window.__R3D;
      const scene = r?.scene ?? null;
      // Fallback: count via getStats + canvas
      const c = document.querySelector('#stage canvas');
      const kids = r && r.debugScene
        ? r.debugScene()
        : null;
      return {
        kids,
        backend: document.querySelector('#r3d-stats')?.textContent?.split('\\n')[0] ?? '',
        w: c?.width ?? 0,
        h: c?.height ?? 0,
        adapter: !!navigator.gpu,
      };
    })()`,
  );
  const gl = sceneInfo;
  await shot(send, join(outDir, 'zoom1.png'));

  await evalValue(send, 'window.__R3D.setZoom(window.__R3D.maxZoom)');
  await sleep(2000);
  const zoomMax = await evalValue(send, 'window.__R3D.getStats()');
  await shot(send, join(outDir, 'zoom-max.png'));

  const statsText = await evalValue(send, 'document.querySelector("#r3d-stats")?.textContent ?? ""');
  console.log(JSON.stringify({ url, gl, zoom1, zoomMax, statsText, logs, shots: outDir }, null, 2));
} finally {
  try { ws?.close(); } catch { /* ignore */ }
  proc.kill();
  await sleep(300);
  await rm(userData, { recursive: true, force: true });
}

async function waitJson(path) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      if (res.ok) return await res.json();
    } catch {
      /* chrome still starting */
    }
    await sleep(100);
  }
  throw new Error(`chrome debug endpoint not ready: ${path}`);
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function evalValue(send, expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (result.exceptionDetails) {
    throw new Error(result.exceptionDetails.text + ' ' + (result.exceptionDetails.exception?.description ?? ''));
  }
  return result.result?.value;
}

async function poll(send, expression, timeoutMs) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const value = await evalValue(send, expression);
    if (value) return value;
    await sleep(200);
  }
  return false;
}

async function shot(send, file) {
  const { data } = await send('Page.captureScreenshot', { format: 'png' });
  await writeFile(file, Buffer.from(data, 'base64'));
}
