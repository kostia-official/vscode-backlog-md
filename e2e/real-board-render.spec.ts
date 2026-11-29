/**
 * Render bench: the board messages saved by `scripts/board-baseline.ts --payload`
 * (env `BOARD_PAYLOAD`) are posted to the kanban; prints the perfRender time and
 * the cards in the DOM. Skipped without `BOARD_PAYLOAD`.
 */
import * as fs from 'fs';
import { test, expect } from '@playwright/test';
import { installVsCodeMock, postMessageToWebview, getPostedMessages } from './fixtures/vscode-mock';

const payload = process.env.BOARD_PAYLOAD;

test.skip(!payload, 'set BOARD_PAYLOAD to a file from scripts/board-baseline.ts --payload');

test('real board render time', async ({ page }) => {
  const messages = JSON.parse(fs.readFileSync(payload!, 'utf8'));
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  for (const m of messages)
    await postMessageToWebview(page, { ...m, perf: m.type === 'tasksUpdated' });
  await expect
    .poll(async () => (await getPostedMessages(page)).filter((m) => m.type === 'perfRender'), {
      timeout: 30_000,
    })
    .toHaveLength(1);
  const render = (await getPostedMessages(page)).find((m) => m.type === 'perfRender')!;
  const domCards = await page.locator('.task-list [data-task-id]').count();
  console.log(
    `render ms ${Number(render.ms).toFixed(1)}, cards ${render.cards}, DOM cards ${domCards}`
  );
});
