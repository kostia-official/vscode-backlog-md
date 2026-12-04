/**
 * The search field on the kanban toolbar: it matches a card by any part of its id or title,
 * shows a collapsed column that holds a match, and keeps drops in place among hidden cards.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  installVsCodeMock,
  postMessageToWebview,
  getPostedMessages,
  clearPostedMessages,
} from './fixtures/vscode-mock';
import type { Task } from '../src/webview/lib/types';

function task(id: string, title: string, status: string, ordinal?: number): Task {
  return {
    id,
    title,
    status,
    ordinal,
    labels: [],
    assignee: [],
    dependencies: [],
    acceptanceCriteria: [],
    definitionOfDone: [],
    filePath: `/test/tasks/${id.toLowerCase()}.md`,
  };
}

const tasks = [
  { ...task('D-7', 'Fix the dragon breath', 'To Do', 3000), labels: ['bug'] },
  task('D-123', 'Board search field', 'To Do', 4000),
  task('D-40', 'Shop prices', 'In Progress'),
  task('D-9', 'Old done thing', 'Done'),
];

async function setup(page: Page) {
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, {
    type: 'statusesUpdated',
    statuses: ['To Do', 'In Progress', 'Done'],
  });
  await postMessageToWebview(page, { type: 'milestonesUpdated', milestones: [] });
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
  await page.waitForTimeout(100);
}

const search = (page: Page) => page.locator('#kanban-view [data-testid="search-input"]');
const cardIds = (page: Page) =>
  page
    .locator('.task-card')
    .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.taskId));

test.describe('Kanban search', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page);
  });

  test('sits right after the label filter; a title word or a number finds the card', async ({
    page,
  }) => {
    expect(
      await page
        .locator('.kanban-toolbar [data-testid="label-filter"]')
        .evaluate((el) => (el.nextElementSibling as HTMLElement | null)?.dataset.testid)
    ).toBe('search-input');

    await search(page).fill('DRAGON');
    expect(await cardIds(page)).toEqual(['D-7']);
    await search(page).fill('d-123');
    expect(await cardIds(page)).toEqual(['D-123']);
    await search(page).fill('40');
    expect(await cardIds(page)).toEqual(['D-40']);
    await search(page).fill('');
    await expect(page.locator('.task-card')).toHaveCount(4);
  });

  test('/ focuses the board search', async ({ page }) => {
    await page.keyboard.press('/');
    await expect(search(page)).toBeFocused();
  });

  test('a collapsed column with a match shows the card', async ({ page }) => {
    await postMessageToWebview(page, { type: 'columnCollapseChanged', collapsedColumns: ['Done'] });
    await expect(page.locator('[data-testid="task-D-9"]')).toBeHidden();
    await search(page).fill('old done');
    await expect(page.locator('[data-testid="task-D-9"]')).toBeVisible();
  });

  test('a drop below the last shown card lands before the hidden cards', async ({ page }) => {
    await postMessageToWebview(page, {
      type: 'tasksUpdated',
      tasks: [
        task('D-1', 'Alpha one', 'To Do', 3000),
        task('D-2', 'Beta two', 'To Do', 4000),
        task('D-3', 'Alpha three', 'In Progress'),
      ],
    });
    await search(page).fill('alpha');
    await clearPostedMessages(page);
    const list = page.locator('[data-testid="task-list-To Do"]');
    const box = (await list.boundingBox())!;
    await page.locator('[data-testid="task-D-3"]').dragTo(list, {
      targetPosition: { x: box.width / 2, y: box.height - 4 },
    });
    const move = (await getPostedMessages(page)).find((m) => m.type === 'updateTaskStatus');
    expect(move).toMatchObject({ taskId: 'D-3', status: 'To Do', ordinal: 3500 });
  });
});
