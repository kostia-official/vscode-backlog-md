/**
 * The perf render hook: a board message marked `perf` is answered with one
 * `perfRender` after the board paints it; an unmarked one gets no answer.
 */
import { test, expect, type Page } from '@playwright/test';
import { installVsCodeMock, postMessageToWebview, getPostedMessages } from './fixtures/vscode-mock';

const tasks = [
  {
    id: 'TASK-1',
    title: 'One',
    status: 'To Do',
    labels: [],
    assignee: [],
    dependencies: [],
    acceptanceCriteria: [],
    definitionOfDone: [],
    filePath: '/test/tasks/task-1.md',
  },
];

async function open(page: Page) {
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, { type: 'statusesUpdated', statuses: ['To Do', 'Done'] });
}

const perfRenders = async (page: Page) =>
  (await getPostedMessages(page)).filter((m) => m.type === 'perfRender');

test('a perf board message posts one perfRender with the card count', async ({ page }) => {
  await open(page);
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks, perf: true });
  await expect.poll(() => perfRenders(page)).toHaveLength(1);
  const [render] = await perfRenders(page);
  expect(render.cards).toBe(1);
  expect(render.ms).toBeGreaterThanOrEqual(0);
});

test('a board message without perf posts no perfRender', async ({ page }) => {
  await open(page);
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
  await expect(page.locator('[data-testid="task-TASK-1"]')).toBeVisible();
  await page.waitForTimeout(200);
  expect(await perfRenders(page)).toHaveLength(0);
});
