/**
 * A kanban drop shows at once from the webview's pending state: no host answer is needed,
 * a stale full load does not undo it, and only `taskUpdateError` puts the card back.
 */
import { test, expect, type Page, type Locator } from '@playwright/test';
import {
  installVsCodeMock,
  postMessageToWebview,
  getPostedMessages,
  clearPostedMessages,
} from './fixtures/vscode-mock';
import { STATUSES, doneTask, type SlimTask } from './fixtures/bigBoard';

const card = (id: string, status: string, ordinal: number): SlimTask => ({
  id,
  title: `Task ${id}`,
  status,
  labels: [],
  assignee: [],
  dependencies: [],
  filePath: `/b/${id}.md`,
  ordinal,
});

const tasks: SlimTask[] = [
  card('A', 'Backlog', 1000),
  card('B', 'Backlog', 2000),
  card('C', 'Backlog', 3000),
  card('P', 'In Progress', 1000),
  ...Array.from({ length: 60 }, (_, i) => doneTask(i + 1)),
];

async function open(page: Page, board: SlimTask[] = tasks) {
  // Cards animate in; a drag that starts mid-animation misses its target
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, { type: 'statusesUpdated', statuses: STATUSES });
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks: board });
  await expect(page.locator('[data-testid="task-A"]')).toBeVisible();
  await clearPostedMessages(page);
}

const ids = (page: Page, status: string) =>
  page
    .locator(`[data-testid="task-list-${status}"] .task-card`)
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.taskId));

const task = (page: Page, id: string) => page.locator(`[data-testid="task-${id}"]`);

/** Drop onto the top edge (before) or the bottom edge (after) of a card. */
async function dropOn(page: Page, id: string, target: Locator, edge: 'top' | 'bottom') {
  const box = (await target.boundingBox())!;
  await task(page, id).dragTo(target, {
    targetPosition: { x: box.width / 2, y: edge === 'top' ? 3 : box.height - 3 },
  });
}

const posted = async (page: Page, type: string) =>
  (await getPostedMessages(page)).filter((m) => m.type === type);

test.describe('Board drag', () => {
  test.beforeEach(async ({ page }) => open(page));

  test('Reorder shows at once', async ({ page }) => {
    await dropOn(page, 'C', task(page, 'A'), 'top');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['C', 'A', 'B']);
    expect(await posted(page, 'reorderTasks')).toHaveLength(1);
  });

  test('Stale reload does not undo a drop', async ({ page }) => {
    await dropOn(page, 'C', task(page, 'A'), 'top');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['C', 'A', 'B']);
    await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
    await postMessageToWebview(page, { type: 'taskUpdateSuccess', taskId: 'C' });
    await page.waitForTimeout(100);
    expect(await ids(page, 'Backlog')).toEqual(['C', 'A', 'B']);
  });

  test('Two quick drags', async ({ page }) => {
    await dropOn(page, 'A', task(page, 'C'), 'bottom');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['B', 'C', 'A']);
    await dropOn(page, 'B', task(page, 'A'), 'bottom');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['C', 'A', 'B']);
    const [first, second] = await posted(page, 'reorderTasks');
    const aOrdinal = first.updates.find((u: { taskId: string }) => u.taskId === 'A').ordinal;
    const bOrdinal = second.updates.find((u: { taskId: string }) => u.taskId === 'B').ordinal;
    expect(bOrdinal).toBeGreaterThan(aOrdinal);
  });

  test('Reorder write fails', async ({ page }) => {
    await dropOn(page, 'C', task(page, 'A'), 'top');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['C', 'A', 'B']);
    await postMessageToWebview(page, {
      type: 'taskUpdateError',
      taskId: 'C',
      originalStatus: 'Backlog',
      message: 'Failed to reorder C',
    });
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['A', 'B', 'C']);
    await expect(page.locator('.toast')).toContainText('Failed to reorder C');
  });

  test('Status change write fails', async ({ page }) => {
    await dropOn(page, 'A', task(page, 'P'), 'bottom');
    await expect.poll(() => ids(page, 'In Progress')).toEqual(['P', 'A']);
    await postMessageToWebview(page, {
      type: 'taskUpdateError',
      taskId: 'A',
      originalStatus: 'Backlog',
      message: 'Failed to move A',
    });
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['A', 'B', 'C']);
    expect(await ids(page, 'In Progress')).toEqual(['P']);
  });

  test('one error undoes every card of a status drop', async ({ page }) => {
    const noOrdinal = (id: string) => ({ ...card(id, 'In Progress', 0), ordinal: undefined });
    await open(page, [card('A', 'Backlog', 1000), noOrdinal('Q1'), noOrdinal('Q2')]);
    await dropOn(page, 'A', task(page, 'Q2'), 'bottom');
    await expect.poll(() => ids(page, 'In Progress')).toEqual(['Q1', 'Q2', 'A']);
    const [msg] = await posted(page, 'updateTaskStatus');
    expect(msg.additionalOrdinalUpdates.length).toBeGreaterThan(0);
    await expect(task(page, 'Q1')).toHaveAttribute('data-ordinal', /\d/);
    await postMessageToWebview(page, {
      type: 'taskUpdateError',
      taskId: 'A',
      originalStatus: 'Backlog',
      message: 'Failed to move A',
    });
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['A']);
    await expect(task(page, 'Q1')).not.toHaveAttribute('data-ordinal', /\d/);
    await expect(task(page, 'Q2')).not.toHaveAttribute('data-ordinal', /\d/);
  });

  test('dragging down, the indicator is where the card lands', async ({ page }) => {
    const box = (await task(page, 'C').boundingBox())!;
    await task(page, 'A').hover();
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + 5, { steps: 5 });
    await page.mouse.move(box.x + box.width / 2, box.y + 6);
    const order = () =>
      page
        .locator('[data-testid="task-list-Backlog"] > *')
        .evaluateAll((els) =>
          els.map((e) =>
            e.classList.contains('drop-indicator') ? '|' : (e as HTMLElement).dataset.taskId
          )
        );
    await expect.poll(order).toEqual(['A', 'B', '|', 'C']);
    await page.keyboard.press('Escape');
    await page.mouse.up();
    // The same drop lands where the indicator was
    await dropOn(page, 'A', task(page, 'C'), 'top');
    await expect.poll(() => ids(page, 'Backlog')).toEqual(['B', 'A', 'C']);
  });

  test('Drag into Done', async ({ page }) => {
    const shownDone = await ids(page, 'Done');
    expect(shownDone).toHaveLength(50);
    await dropOn(page, 'B', task(page, 'DONE-1'), 'top');
    await expect.poll(async () => (await ids(page, 'Done'))[0]).toBe('B');
    expect((await ids(page, 'Done')).slice(1)).toEqual(shownDone);
    // drop into Done posts no ordinal updates
    const [msg] = await posted(page, 'updateTaskStatus');
    expect(msg).toMatchObject({ taskId: 'B', status: 'Done' });
    expect(msg.ordinal).toBeUndefined();
    expect(msg.additionalOrdinalUpdates ?? []).toEqual([]);
  });
});
