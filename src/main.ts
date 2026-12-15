import { bootReport, hideBootLoader, setBootProgress } from './bootLoader';
import { runDeterminismSelfTest } from './save';
import { readSelftestFlag } from './urlFlags';
import './style.css';

/**
 * Sole entry: three.js WebGPU client. The Pixi 2D path was removed.
 */
async function boot(): Promise<void> {
  const appRoot = document.querySelector<HTMLElement>('#app');
  if (!appRoot) throw new Error('#app missing');

  setBootProgress(0.02, 'Starting…');

  if (readSelftestFlag()) {
    const result = runDeterminismSelfTest();
    console.log(result.message);
    appRoot.innerHTML = `<pre class="selftest ${result.pass ? 'pass' : 'fail'}">${result.message}</pre>`;
    await hideBootLoader();
    return;
  }

  setBootProgress(0.06, 'Loading game…');
  const { runRenderer3D } = await import('./render3d/run');
  setBootProgress(0.1, 'Preparing renderer…');
  await runRenderer3D(appRoot, bootReport);
  await hideBootLoader();
}

void boot();
