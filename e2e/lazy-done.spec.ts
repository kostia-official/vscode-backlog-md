/**
 * The Done column of the flat kanban renders its newest 50 cards and a button for the rest.
 * The shown count lives in the webview: it survives patches, full loads and tab switches,
 * and a new webview starts at 50 again.
 */
import { test, expect, type Page } from '@playwright/test';
import {
  installVsCodeMock,
  postMessageToWebview,
  getPostedMessages,
  clearPostedMessages,
} from './fixtures/vscode-mock';
import { STATUSES, bigBoard, doneTask, openTask, type SlimTask } from './fixtures/bigBoard';

const doneCards = (page: Page) => page.locator('[data-testid="task-list-Done"] .task-card');
const doneHeader = (page: Page) => page.locator('[data-testid="column-Done"] .column-count');
const showMore = (page: Page) => page.locator('[data-testid="done-show-more"]');

async function open(page: Page, tasks: SlimTask[]) {
  await installVsCodeMock(page);
  await page.goto('/tasks.html');
  await page.waitForTimeout(100);
  await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
  await postMessageToWebview(page, { type: 'statusesUpdated', statuses: STATUSES });
  await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
  await expect(doneCards(page).first()).toBeVisible();
}

const doneIds = (page: Page) =>
  doneCards(page).evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.taskId));

test.describe('Lazy Done column', () => {
  test('699 Done show the newest 50, every other card, the full header and the button', async ({
    page,
  }) => {
    await open(page, bigBoard(699, 136));
    expect(await doneIds(page)).toEqual(Array.from({ length: 50 }, (_, i) => `DONE-${i + 1}`));
    await expect(page.locator('[data-testid="task-list-Backlog"] .task-card')).toHaveCount(68);
    await expect(page.locator('[data-testid="task-list-In Progress"] .task-card')).toHaveCount(68);
    await expect(doneHeader(page)).toHaveText('699');
    await expect(showMore(page)).toHaveText('Show 50 more (649 hidden)');
  });

  test('show more posts nothing, appends the next 50 and keeps the scroll', async ({ page }) => {
    await open(page, bigBoard(699, 136));
    await showMore(page).scrollIntoViewIfNeeded();
    const scroll = await page.evaluate(() => document.scrollingElement!.scrollTop);
    await clearPostedMessages(page);
    await showMore(page).click();
    await expect(doneCards(page)).toHaveCount(100);
    expect(await getPostedMessages(page)).toEqual([]);
    expect(await doneIds(page)).toEqual(Array.from({ length: 100 }, (_, i) => `DONE-${i + 1}`));
    expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(scroll);
    await expect(showMore(page)).toHaveText('Show 50 more (599 hidden)');
  });

  test('62 Done: Show 12 more, a click removes the button', async ({ page }) => {
    await open(page, bigBoard(62, 4));
    await expect(showMore(page)).toHaveText('Show 12 more');
    await showMore(page).click();
    await expect(doneCards(page)).toHaveCount(62);
    await expect(showMore(page)).toHaveCount(0);
  });

  test('12 Done shows no button', async ({ page }) => {
    await open(page, bigBoard(12, 4));
    await expect(doneCards(page)).toHaveCount(12);
    await expect(showMore(page)).toHaveCount(0);
  });

  test('A newly Done task does not hide shown cards', async ({ page }) => {
    await open(page, bigBoard(699, 136));
    const before = await doneIds(page);
    const now = new Date(Date.UTC(2026, 5, 1)).toISOString();
    await postMessageToWebview(page, {
      type: 'tasksPatched',
      upserts: [openTask(1, { status: 'Done', doneAt: now })],
      removedKeys: [],
    });
    await expect(doneHeader(page)).toHaveText('700');
    const after = await doneIds(page);
    expect(after[0]).toBe('OPEN-1');
    expect(after.slice(1)).toEqual(before);
  });

  test('Tab switch keeps the shown count', async ({ page }) => {
    const tasks = bigBoard(699, 136);
    await open(page, tasks);
    await showMore(page).click();
    await expect(doneCards(page)).toHaveCount(100);
    await postMessageToWebview(page, {
      type: 'tasksPatched',
      upserts: [openTask(2, { title: 'renamed' })],
      removedKeys: [],
    });
    await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
    await expect(doneCards(page)).toHaveCount(100);
    await page.locator('[data-testid="tab-list"]').click();
    await expect(page.locator('[data-testid="task-list-Done"]')).toHaveCount(0);
    await page.locator('[data-testid="tab-kanban"]').click();
    await expect(doneCards(page)).toHaveCount(100);
  });

  test('Reopen resets the shown count', async ({ page }) => {
    const tasks = bigBoard(699, 136);
    await open(page, tasks);
    await showMore(page).click();
    await expect(doneCards(page)).toHaveCount(100);
    await page.reload();
    await page.waitForTimeout(100);
    await postMessageToWebview(page, { type: 'viewModeChanged', viewMode: 'kanban' });
    await postMessageToWebview(page, { type: 'statusesUpdated', statuses: STATUSES });
    await postMessageToWebview(page, { type: 'tasksUpdated', tasks });
    await expect(doneCards(page)).toHaveCount(50);
  });

  test('a label filter counts only the matching Done cards', async ({ page }) => {
    const tasks = bigBoard(699, 136).map((t, i) =>
      t.status === 'Done' && i < 80 ? { ...t, labels: ['ui'] } : t
    );
    await open(page, tasks);
    await page.locator('[data-testid="label-filter"] summary').click();
    await page.locator('[data-testid="label-filter-option-ui"]').check();
    await expect(doneHeader(page)).toHaveText('80');
    await expect(showMore(page)).toHaveText('Show 30 more');
  });

  test('milestone grouping shows every Done card and no button', async ({ page }) => {
    await open(page, bigBoard(120, 4));
    await page.locator('[data-grouping="milestone"]').click();
    await expect(doneCards(page)).toHaveCount(120);
    await expect(showMore(page)).toHaveCount(0);
  });

  test('list search finds the oldest Done task by a word in its description', async ({ page }) => {
    const tasks: SlimTask[] = [
      ...bigBoard(698, 136),
      doneTask(699, { description: 'the zebracorn migration' }),
    ];
    await open(page, tasks);
    await page.locator('[data-testid="tab-list"]').click();
    await page.locator('[data-testid="status-filter"]').selectOption('all');
    await page.locator('[data-testid="search-input"]').fill('zebracorn');
    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr')).toContainText('Done task 699');
  });

  test('board search finds the oldest Done task by its number', async ({ page }) => {
    await open(page, bigBoard(699, 136));
    await page.locator('#kanban-view [data-testid="search-input"]').fill('DONE-699');
    expect(await doneIds(page)).toEqual(['DONE-699']);
    await expect(doneHeader(page)).toHaveText('1');
  });
});
