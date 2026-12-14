import { runDeterminismSelfTest } from './save';
import { readSelftestFlag } from './urlFlags';
import './style.css';

/**
 * Sole entry: three.js WebGPU client. The Pixi 2D path was removed.
 */
async function boot(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) throw new Error('#app missing');

  if (readSelftestFlag()) {
    const result = runDeterminismSelfTest();
    console.log(result.message);
    appRoot.innerHTML = `<pre class="selftest ${result.pass ? 'pass' : 'fail'}">${result.message}</pre>`;
    return;
  }

  const { runRenderer3D } = await import('./render3d/run');
  await runRenderer3D(appRoot);
}

void boot();
