import { tick } from 'svelte';
import { vscode } from '../stores/vscode.svelte';

const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** For a board message marked `perf`, report how long the board took to paint it. */
export function installPerfRender(): void {
  window.addEventListener('message', async (event: MessageEvent) => {
    const message = event.data;
    const board = message?.type === 'tasksUpdated' || message?.type === 'tasksPatched';
    if (!board || !message.perf) return;
    const start = performance.now();
    await tick();
    await frame();
    await frame();
    const cards = (message.tasks ?? message.upserts).length;
    vscode.postMessage({ type: 'perfRender', ms: performance.now() - start, cards });
  });
}
