import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { createMockExtensionContext } from '../mocks/vscode';
import { TasksViewProvider } from '../../providers/TasksViewProvider';
import type { BacklogParser } from '../../core/BacklogParser';
import type { ExtensionMessage, Task } from '../../core/types';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

const task = (id: string, status: string): Task => ({
  id,
  title: id,
  status,
  labels: [],
  assignee: [],
  dependencies: [],
  acceptanceCriteria: [],
  definitionOfDone: [],
  filePath: `/b/${id}.md`,
});

/** A sidebar view whose dispose and visibility events the test fires. */
function view() {
  const posted: ExtensionMessage[] = [];
  const fire = { dispose: () => {}, visibility: () => {} };
  const v = {
    visible: true,
    webview: {
      html: '',
      options: {},
      asWebviewUri: vi.fn((uri) => uri),
      onDidReceiveMessage: vi.fn(() => ({ dispose: vi.fn() })),
      postMessage: vi.fn(async (m: ExtensionMessage) => {
        posted.push(m);
        return true;
      }),
      cspSource: 'test-csp',
    },
    onDidDispose: vi.fn((cb: () => void) => {
      fire.dispose = cb;
      return { dispose: vi.fn() };
    }),
    onDidChangeVisibility: vi.fn((cb: () => void) => {
      fire.visibility = cb;
      return { dispose: vi.fn() };
    }),
  };
  const of = <T extends ExtensionMessage['type']>(type: T) =>
    posted.filter((m) => m.type === type) as Extract<ExtensionMessage, { type: T }>[];
  return { v, posted, fire, of };
}

describe('TasksViewProvider lifecycle', () => {
  let tasks: Task[];
  let provider: TasksViewProvider;

  afterEach(() => initLog(undefined));

  beforeEach(() => {
    tasks = [task('T-1', 'To Do'), task('T-2', 'To Do')];
    const parser = {
      getTasks: vi.fn(async () => tasks),
      getTasksWithCrossBranch: vi.fn(async () => tasks),
      getConfig: vi.fn(async () => ({})),
      getStatuses: vi.fn(async () => ['To Do', 'Done']),
      getMilestones: vi.fn(async () => []),
      getDrafts: vi.fn(async () => []),
      getCompletedTasks: vi.fn(async () => []),
      getArchivedTasks: vi.fn(async () => []),
    } as unknown as BacklogParser;
    const context = createMockExtensionContext() as unknown as vscode.ExtensionContext;
    provider = new TasksViewProvider(vscode.Uri.file('/ext'), parser, context);
  });

  const resolve = (v: ReturnType<typeof view>['v']) =>
    provider.resolveWebviewView(
      v as unknown as vscode.WebviewView,
      {} as vscode.WebviewViewResolveContext,
      {} as vscode.CancellationToken
    );

  it('Sidebar closed and opened', async () => {
    const first = view();
    resolve(first.v);
    await vi.waitFor(() => expect(first.of('tasksUpdated')).toHaveLength(1));
    first.fire.dispose();
    const before = first.posted.length;
    tasks = [task('T-1', 'Done'), task('T-2', 'To Do')];
    await provider.refresh('watcher');
    expect(first.posted.length).toBe(before);

    const second = view();
    resolve(second.v);
    await vi.waitFor(() => expect(second.of('tasksUpdated')).toHaveLength(1));
    const [full] = second.of('tasksUpdated');
    expect(full.tasks.map((t) => t.status)).toEqual(['Done', 'To Do']);
  });

  it('Sidebar hidden', async () => {
    const log = fakeLog();
    const side = view();
    resolve(side.v);
    await vi.waitFor(() => expect(side.of('tasksUpdated')).toHaveLength(1));
    side.v.visible = false;
    side.fire.visibility();
    const before = side.posted.length;
    tasks = [task('T-1', 'Done'), task('T-2', 'To Do')];
    await provider.refresh('watcher');
    expect(side.posted.length).toBe(before);

    // VS Code rebuilds a hidden sidebar's webview: shown again, it gets the whole board.
    side.v.visible = true;
    side.fire.visibility();
    await vi.waitFor(() => expect(side.of('tasksUpdated')).toHaveLength(2));
    const full = side.of('tasksUpdated')[1];
    expect(full.tasks.map((t) => t.status)).toEqual(['Done', 'To Do']);
    expect(side.of('tasksPatched')).toEqual([]);
    expect(log.find('reread', 'warn')).toEqual([]);
  });
});
