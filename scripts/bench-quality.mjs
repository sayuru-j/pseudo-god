/**
 * Sample fps/draws at high and low quality for ?r=3d.
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const chrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const port = 9335;
const userData = await mkdtemp(join(tmpdir(), 'r3d-q-'));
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
    'http://localhost:5173/?r=3d&seed=69',
  ],
  { stdio: 'ignore' },
);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitJson(path) {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      if (res.ok) return await res.json();
    } catch {
      /* chrome booting */
    }
    await sleep(100);
  }
  throw new Error(`no debug ${path}`);
}

try {
  await waitJson('/json/version');
  const list = await waitJson('/json/list');
  const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  if (!page) throw new Error('no page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve);
    ws.addEventListener('error', () => reject(new Error('ws')));
  });

  let nextId = 0;
  const pending = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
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

  const evalValue = async (expression) => {
    const result = await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text);
    }
    return result.result?.value;
  };

  await send('Runtime.enable');
  for (let i = 0; i < 120; i++) {
    if (await evalValue('Boolean(window.__R3D)')) break;
    await sleep(200);
  }
  await sleep(3500);

  await evalValue('window.__R3D.setZoom(1)');
  await evalValue('window.__R3D.setQuality("high")');
  await sleep(2500);
  const high = await evalValue(
    '({ stats: window.__R3D.getStats(), scene: window.__R3D.debugScene(), text: document.querySelector("#r3d-stats")?.textContent })',
  );

  await evalValue('window.__R3D.setQuality("low")');
  await sleep(2500);
  const low = await evalValue(
    '({ stats: window.__R3D.getStats(), scene: window.__R3D.debugScene(), text: document.querySelector("#r3d-stats")?.textContent })',
  );

  console.log(JSON.stringify({ high, low }, null, 2));
  ws.close();
} finally {
  proc.kill();
  await sleep(200);
  await rm(userData, { recursive: true, force: true });
}
