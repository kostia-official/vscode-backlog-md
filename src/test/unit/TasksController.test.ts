import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as vscode from 'vscode';
import { createMockExtensionContext } from '../mocks/vscode';
import { TasksController, TasksHost } from '../../providers/TasksController';
import { TaskDetailProvider } from '../../providers/TaskDetailProvider';
import { BacklogParser } from '../../core/BacklogParser';
import { BacklogWriter } from '../../core/BacklogWriter';
import { ExtensionMessage, Task } from '../../core/types';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

/**
 * Direct unit tests for the host-agnostic TasksController, driven through a mock
 * host with no VS Code WebviewView/WebviewPanel involved. This proves the
 * controller's data loading and message handling depend only on the injected
 * TasksHost interface (TASK-164.1 AC#1, AC#6).
 */
describe('TasksController', () => {
  let mockParser: BacklogParser;
  let mockContext: vscode.ExtensionContext;
  let posted: ExtensionMessage[];
  let ready: boolean;
  let host: TasksHost;

  function createHost(kind: 'sidebar' | 'editor' = 'editor'): TasksHost {
    return {
      kind,
      postMessage: (message) => {
        posted.push(message);
      },
      isReady: () => ready,
    };
  }

  function postedTypes(): string[] {
    return posted.map((m) => m.type);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    posted = [];
    ready = true;
    mockContext = createMockExtensionContext() as unknown as vscode.ExtensionContext;
    host = createHost();

    mockParser = {
      getTasks: vi.fn().mockResolvedValue([]),
      getTasksWithCrossBranch: vi.fn().mockResolvedValue([]),
      getTask: vi.fn(),
      getConfig: vi.fn().mockResolvedValue({}),
      getStatuses: vi.fn().mockResolvedValue(['To Do', 'In Progress', 'Done']),
      getMilestones: vi.fn().mockResolvedValue([]),
      getDrafts: vi.fn().mockResolvedValue([]),
      getCompletedTasks: vi.fn().mockResolvedValue([]),
      getArchivedTasks: vi.fn().mockResolvedValue([]),
      getBacklogPath: vi.fn().mockReturnValue('/fake/backlog'),
    } as unknown as BacklogParser;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes the host kind discriminator path (works with an editor host)', async () => {
    const editor = new TasksController(createHost('editor'), mockParser, mockContext);
    await editor.refresh();
    expect(postedTypes()).toContain('tasksUpdated');
  });

  it('routes all output through the injected host.postMessage', async () => {
    const controller = new TasksController(host, mockParser, mockContext);
    await controller.refresh();
    expect(posted.length).toBeGreaterThan(0);
    expect(postedTypes()).toContain('statusesUpdated');
    expect(postedTypes()).toContain('tasksUpdated');
  });

  it('does no work and posts nothing when the host is not ready', async () => {
    ready = false;
    const controller = new TasksController(host, mockParser, mockContext);
    await controller.refresh();
    expect(posted).toHaveLength(0);
    expect(mockParser.getTasks).not.toHaveBeenCalled();
  });

  it('posts noBacklogFolder when there is no parser', async () => {
    const controller = new TasksController(host, undefined, mockContext);
    await controller.refresh();
    expect(postedTypes()).toEqual(['noBacklogFolder']);
  });

  it('setViewMode persists to workspaceState and posts activeTabChanged', () => {
    const controller = new TasksController(host, mockParser, mockContext);
    controller.setViewMode('list');
    expect(mockContext.workspaceState.get('backlog.viewMode')).toBe('list');
    expect(posted).toContainEqual({ type: 'activeTabChanged', tab: 'list' });
    expect(posted).toContainEqual({ type: 'viewModeChanged', viewMode: 'list' });
  });

  it('setFilter and filterByLabel post their messages', () => {
    const controller = new TasksController(host, mockParser, mockContext);
    controller.setFilter('status:To Do');
    controller.filterByLabel('bug');
    expect(posted).toContainEqual({ type: 'setFilter', filter: 'status:To Do' });
    expect(posted).toContainEqual({ type: 'setLabelFilter', label: 'bug' });
  });

  it('re-sends the dashboard stats at local midnight', async () => {
    vi.useFakeTimers({ now: new Date(2026, 9, 5, 23, 59) });
    try {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('dashboard');
      await vi.advanceTimersByTimeAsync(0);
      const stats = () => posted.filter((m) => m.type === 'statsUpdated');
      expect(stats()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(61_000);
      expect(stats()).toHaveLength(2);
      const last = stats()[1] as Extract<ExtensionMessage, { type: 'statsUpdated' }>;
      expect(last.stats.last7Days.at(-1)?.date).toBe('2026-10-06');
    } finally {
      vi.useRealTimers();
    }
  });

  describe('label filter', () => {
    const labelPosts = () => posted.filter((m) => m.type === 'setLabelFilter');

    it('filterByLabel from the dashboard switches to list', () => {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('dashboard');
      posted = [];
      controller.filterByLabel('bug');
      expect(posted).toContainEqual({ type: 'activeTabChanged', tab: 'list' });
    });

    it('filterByLabel on kanban stays on kanban', () => {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('kanban');
      posted = [];
      controller.filterByLabel('bug');
      expect(postedTypes()).not.toContain('activeTabChanged');
      expect(labelPosts()).toEqual([{ type: 'setLabelFilter', label: 'bug' }]);
    });

    it('re-posts the label on each refresh until the webview acknowledges it', async () => {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('kanban');
      controller.filterByLabel('bug');
      await controller.refresh();
      await controller.refresh();
      expect(labelPosts()).toHaveLength(3);

      await controller.handleMessage({ type: 'labelFilterApplied', label: 'bug' });
      posted = [];
      await controller.refresh();
      expect(labelPosts()).toEqual([]);
    });

    it('a pending label switches a board reloaded on the dashboard to list', async () => {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('kanban');
      controller.filterByLabel('bug');
      await mockContext.workspaceState.update('backlog.viewMode', 'dashboard');
      controller.loadPersistedState();
      posted = [];
      await controller.refresh();
      await new Promise((r) => setTimeout(r, 0));
      expect(posted).toContainEqual({ type: 'activeTabChanged', tab: 'list' });
      expect(labelPosts()).toEqual([{ type: 'setLabelFilter', label: 'bug' }]);
    });

    it('a filterByStatus message filters this same board', async () => {
      const controller = new TasksController(host, mockParser, mockContext);
      controller.setViewMode('dashboard');
      posted = [];
      await controller.handleMessage({ type: 'filterByStatus', status: 'To Do' });
      expect(posted).toContainEqual({ type: 'activeTabChanged', tab: 'list' });
      expect(posted).toContainEqual({ type: 'setFilter', filter: 'status:To Do' });
    });

    it('configUpdated carries the config labels', async () => {
      (mockParser.getConfig as ReturnType<typeof vi.fn>).mockResolvedValue({
        project_name: 'P',
        labels: ['docs', 'bug'],
      });
      const controller = new TasksController(host, mockParser, mockContext);
      await controller.refresh();
      expect(posted).toContainEqual({
        type: 'configUpdated',
        config: { projectName: 'P', labels: ['docs', 'bug'] },
      });
    });
  });

  it('setActiveEditedTaskId posts activeEditedTaskChanged', () => {
    const controller = new TasksController(host, mockParser, mockContext);
    controller.setActiveEditedTaskId('TASK-7');
    expect(posted).toContainEqual({ type: 'activeEditedTaskChanged', taskId: 'TASK-7' });
  });

  it('sidebar host: selectTask drives the Details preview via the selection handler', async () => {
    vi.spyOn(TaskDetailProvider, 'hasActivePanel').mockReturnValue(false);
    const onSelect = vi.fn().mockResolvedValue(undefined);
    const controller = new TasksController(createHost('sidebar'), mockParser, mockContext);
    controller.setTaskSelectionHandler(onSelect);

    await controller.handleMessage({
      type: 'selectTask',
      taskId: 'TASK-42',
      filePath: '/fake/backlog/tasks/task-42.md',
      source: 'local',
      branch: 'main',
    });

    expect(onSelect).toHaveBeenCalledWith({
      taskId: 'TASK-42',
      filePath: '/fake/backlog/tasks/task-42.md',
      source: 'local',
      branch: 'main',
    });
    // Sidebar single-click must not open a detail editor in a specific column.
    expect(vscode.commands.executeCommand).not.toHaveBeenCalledWith(
      'backlog.openTaskDetail',
      expect.anything(),
      expect.objectContaining({ viewColumn: vscode.ViewColumn.Active })
    );
  });

  it('editor host: single-click opens the detail as a tab in the board group, focus kept on board', async () => {
    const onSelect = vi.fn().mockResolvedValue(undefined);
    const controller = new TasksController(createHost('editor'), mockParser, mockContext);
    controller.setTaskSelectionHandler(onSelect);

    await controller.handleMessage({
      type: 'selectTask',
      taskId: 'TASK-42',
      filePath: '/fake/backlog/tasks/task-42.md',
      source: 'local',
      branch: 'main',
    });

    // No sidebar preview handler from the editor host...
    expect(onSelect).not.toHaveBeenCalled();
    // ...instead the detail opens in the board's own group, focus retained on the board.
    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'backlog.openTaskDetail',
      {
        taskId: 'TASK-42',
        filePath: '/fake/backlog/tasks/task-42.md',
        source: 'local',
        branch: 'main',
      },
      { preserveFocus: true, viewColumn: vscode.ViewColumn.Active }
    );
  });

  it('editor host: double-click opens the detail in the board group and takes focus', async () => {
    const controller = new TasksController(createHost('editor'), mockParser, mockContext);

    await controller.handleMessage({
      type: 'openTask',
      taskId: 'TASK-9',
      filePath: '/fake/backlog/tasks/task-9.md',
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'backlog.openTaskDetail',
      {
        taskId: 'TASK-9',
        filePath: '/fake/backlog/tasks/task-9.md',
        source: undefined,
        branch: undefined,
      },
      { viewColumn: vscode.ViewColumn.Active }
    );
  });

  it('sidebar host: double-click opens the detail without the beside hint', async () => {
    const controller = new TasksController(createHost('sidebar'), mockParser, mockContext);

    await controller.handleMessage({
      type: 'openTask',
      taskId: 'TASK-9',
      filePath: '/fake/backlog/tasks/task-9.md',
    });

    expect(vscode.commands.executeCommand).toHaveBeenCalledWith(
      'backlog.openTaskDetail',
      {
        taskId: 'TASK-9',
        filePath: '/fake/backlog/tasks/task-9.md',
        source: undefined,
        branch: undefined,
      },
      // Sidebar passes no placement options (opens in the default column).
      undefined
    );
  });

  it('blocks status updates for read-only cross-branch tasks', async () => {
    (mockParser.getTask as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: 'TASK-REMOTE',
      title: 'Remote Task',
      status: 'To Do',
      source: 'remote',
      branch: 'origin/main',
      labels: [],
      assignee: [],
      dependencies: [],
      acceptanceCriteria: [],
      definitionOfDone: [],
      filePath: '/fake/.backlog/branches/origin-main/remote-task.md',
    } as Task);

    const controller = new TasksController(host, mockParser, mockContext);
    await controller.handleMessage({
      type: 'updateTaskStatus',
      taskId: 'TASK-REMOTE',
      status: 'Done',
    });

    expect(posted).toContainEqual(
      expect.objectContaining({
        type: 'taskUpdateError',
        taskId: 'TASK-REMOTE',
        message: expect.stringContaining('read-only'),
      })
    );
  });

  it('loadPersistedState restores the saved view mode from workspaceState', async () => {
    await mockContext.workspaceState.update('backlog.viewMode', 'list');
    const controller = new TasksController(host, mockParser, mockContext);
    controller.loadPersistedState();
    await controller.refresh();
    expect(posted).toContainEqual({ type: 'activeTabChanged', tab: 'list' });
  });

  it('uses the cross-branch loader when check_active_branches is enabled', async () => {
    (mockParser.getConfig as ReturnType<typeof vi.fn>).mockResolvedValue({
      check_active_branches: true,
    });
    const controller = new TasksController(host, mockParser, mockContext);
    await controller.refresh();
    expect(mockParser.getTasksWithCrossBranch).toHaveBeenCalled();
    expect(mockParser.getTasks).not.toHaveBeenCalled();
  });

  it('logs a load line and a render line when BACKLOG_PERF_LOG is set', async () => {
    const file = path.join(os.tmpdir(), `tasks-perf-${process.pid}-${Date.now()}.jsonl`);
    const saved = process.env.BACKLOG_PERF_LOG;
    process.env.BACKLOG_PERF_LOG = file;
    try {
      (mockParser.getTasks as ReturnType<typeof vi.fn>).mockResolvedValue([
        { id: 'TASK-1', title: 'One', status: 'To Do', dependencies: [] } as unknown as Task,
      ]);
      const controller = new TasksController(host, mockParser, mockContext);
      await controller.refresh();
      expect(posted.find((m) => m.type === 'tasksUpdated')).toMatchObject({ perf: true });
      await controller.handleMessage({ type: 'perfRender', ms: 7, cards: 1 });
      await controller.refresh();
      const lines = fs
        .readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
      expect(lines[0]).toMatchObject({ event: 'load', kind: 'full', cards: 1 });
      expect(lines[0].bytes).toBeGreaterThan(0);
      expect(lines[1]).toMatchObject({ event: 'render', ms: 7, cards: 1 });
      // An unchanged reload posts nothing but is still one load line
      expect(lines[2]).toMatchObject({ event: 'load', kind: 'patch', bytes: 0, changed: 0 });
    } finally {
      if (saved === undefined) delete process.env.BACKLOG_PERF_LOG;
      else process.env.BACKLOG_PERF_LOG = saved;
      fs.rmSync(file, { force: true });
    }
  });

  describe('board writes', () => {
    const card = (id: string, extra: Partial<Task> = {}) =>
      ({
        id,
        title: id,
        status: 'To Do',
        labels: [],
        assignee: [],
        dependencies: [],
        filePath: `/b/${id}.md`,
        description: `about ${id}`,
        ...extra,
      }) as Task;
    const ofType = <T extends ExtensionMessage['type']>(type: T) =>
      posted.filter((m) => m.type === type) as Extract<ExtensionMessage, { type: T }>[];

    async function loaded(tasks: Task[]) {
      (mockParser.getTasks as ReturnType<typeof vi.fn>).mockResolvedValue(tasks);
      (mockParser.getTask as ReturnType<typeof vi.fn>).mockImplementation(async (id: string) =>
        tasks.find((t) => t.id === id)
      );
      const controller = new TasksController(host, mockParser, mockContext);
      await controller.refresh();
      posted.length = 0;
      return controller;
    }

    it('Reorder write fails', async () => {
      const controller = await loaded([card('A'), card('B')]);
      vi.spyOn(BacklogWriter.prototype, 'updateTask').mockRejectedValue(new Error('disk'));
      await controller.handleMessage({
        type: 'reorderTasks',
        updates: [
          { taskId: 'A', ordinal: 1 },
          { taskId: 'B', ordinal: 2 },
        ],
      });
      expect(ofType('taskUpdateSuccess')).toHaveLength(0);
      expect(ofType('taskUpdateError').map((m) => m.taskId)).toEqual(['A', 'B']);
      expect(ofType('taskUpdateError')[0].message).toContain('A');
    });

    it('Status change write fails', async () => {
      const controller = await loaded([card('A'), card('B')]);
      vi.spyOn(BacklogWriter.prototype, 'updateTask').mockRejectedValue(new Error('disk'));
      await controller.handleMessage({
        type: 'updateTaskStatus',
        taskId: 'A',
        status: 'In Progress',
        ordinal: 5,
        additionalOrdinalUpdates: [{ taskId: 'B', ordinal: 1 }],
      });
      expect(ofType('taskUpdateSuccess')).toHaveLength(0);
      expect(ofType('taskUpdateError').map((m) => m.taskId)).toEqual(['A', 'B']);
      expect(ofType('taskUpdateError')[0].message).toContain('A');
    });

    it('Drop with no watcher event', async () => {
      const tasks = [card('A', { ordinal: 1000 }), card('B', { ordinal: 2000 })];
      const controller = await loaded(tasks);
      vi.spyOn(BacklogWriter.prototype, 'updateTask').mockImplementation(async (id, updates) => {
        Object.assign(tasks.find((t) => t.id === id)!, updates);
      });
      await controller.handleMessage({
        type: 'reorderTasks',
        updates: [{ taskId: 'B', ordinal: 500 }],
      });
      await vi.waitFor(() => expect(ofType('tasksPatched')).toHaveLength(1));
      expect(postedTypes().indexOf('taskUpdateSuccess')).toBeLessThan(
        postedTypes().indexOf('tasksPatched')
      );
      expect(ofType('tasksPatched')[0].upserts).toMatchObject([{ id: 'B', ordinal: 500 }]);
    });

    it('switch kanban -> list posts every Done task with description', async () => {
      const controller = await loaded([card('A'), card('D', { status: 'Done' })]);
      controller.setViewMode('list');
      await vi.waitFor(() => expect(ofType('tasksUpdated')).toHaveLength(1));
      const [msg] = ofType('tasksUpdated');
      expect(msg.tasks.find((t) => t.id === 'D')?.description).toBe('about D');
    });
  });
});
