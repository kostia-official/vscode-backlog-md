import { describe, it, expect, vi, afterEach } from 'vitest';
import { BoardFeed } from '../../providers/BoardFeed';
import type { BacklogParser } from '../../core/BacklogParser';
import type { ExtensionMessage, Task } from '../../core/types';
import type { TasksViewMode } from '../../providers/TasksController';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

const task = (n: number, extra: Partial<Task> = {}): Task => ({
  id: `T-${n}`,
  title: `Task ${n}`,
  status: n % 3 ? 'Backlog' : 'Done',
  labels: [],
  assignee: [],
  dependencies: [],
  acceptanceCriteria: [{ id: 1, text: 'ac', checked: false }],
  definitionOfDone: [],
  implementationPlan: 'plan',
  implementationNotes: 'notes',
  finalSummary: 'summary',
  description: `description ${n}`,
  filePath: `/b/t-${n}.md`,
  ordinal: n,
  ...extra,
});

/** `delivered` answers VS Code's postMessage result per message; none means no result. */
function setup(
  initial: Task[],
  mode: TasksViewMode = 'kanban',
  delivered?: (m: ExtensionMessage) => boolean
) {
  let tasks = initial;
  let gate: Promise<void> | null = null;
  const posted: ExtensionMessage[] = [];
  const state: { mode: TasksViewMode; ready: boolean } = { mode, ready: true };
  const read = (list: () => Task[]) =>
    vi.fn(async () => {
      const snapshot = list();
      if (gate) await gate;
      return snapshot;
    });
  const parser = {
    getTasks: read(() => tasks),
    getTasksWithCrossBranch: read(() => tasks),
    getDrafts: read(() => [task(900, { status: 'Draft' })]),
    getArchivedTasks: read(() => [task(901)]),
    getCompletedTasks: vi.fn(async () => []),
    getStatuses: vi.fn(async () => ['Backlog', 'In Progress', 'Done']),
    getMilestones: vi.fn(async () => []),
  } as unknown as BacklogParser;
  const feed = new BoardFeed({
    host: () => 'sidebar',
    parser: () => parser,
    ready: () => state.ready,
    mode: () => state.mode,
    crossBranch: () => false,
    post: (m) => {
      posted.push(m);
      return delivered && Promise.resolve(delivered(m));
    },
    before: async () => {},
    after: () => {},
  });
  const hold = () => {
    let release!: () => void;
    gate = new Promise<void>((r) => (release = r));
    return () => {
      gate = null;
      release();
    };
  };
  const of = <T extends ExtensionMessage['type']>(type: T) =>
    posted.filter((m) => m.type === type) as Extract<ExtensionMessage, { type: T }>[];
  return {
    feed,
    parser,
    posted,
    state,
    hold,
    of,
    setTasks: (next: Task[]) => (tasks = next),
  };
}

const many = Array.from({ length: 836 }, (_, i) => task(i + 1));
const BODY = [
  'acceptanceCriteria',
  'definitionOfDone',
  'implementationPlan',
  'implementationNotes',
  'finalSummary',
];

describe('BoardFeed', () => {
  it('kanban posts every task slim, with no body field and no description', async () => {
    const t = setup(many);
    await t.feed.load();
    const [msg] = t.of('tasksUpdated');
    expect(msg.tasks).toHaveLength(836);
    for (const card of msg.tasks) {
      for (const key of [...BODY, 'description']) expect(card).not.toHaveProperty(key);
    }
  });

  it('list mode posts every task with its description', async () => {
    const t = setup(many, 'list');
    await t.feed.load();
    const [msg] = t.of('tasksUpdated');
    expect(msg.tasks).toHaveLength(836);
    expect(msg.tasks.every((c) => c.description?.startsWith('description'))).toBe(true);
  });

  it('Burst of requests', async () => {
    const t = setup([task(1)]);
    const release = t.hold();
    const first = t.feed.load();
    const burst = Array.from({ length: 5 }, () => t.feed.load());
    release();
    await Promise.all([first, ...burst]);
    expect(t.parser.getTasks).toHaveBeenCalledTimes(2);
  });

  it('Write during a load', async () => {
    const t = setup([task(1), task(2)]);
    await t.feed.load();
    t.posted.length = 0;
    // The stale load reads another edit (T-2's title) but not the write (T-1's ordinal)
    t.setTasks([task(1), task(2, { title: 'edited' })]);
    const release = t.hold();
    const stale = t.feed.load();
    await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(2));
    t.setTasks([task(1, { ordinal: 5 }), task(2, { title: 'edited' })]);
    const written = t.feed.noteWrite();
    release();
    await Promise.all([stale, written]);
    const patches = t.of('tasksPatched');
    expect(patches).toHaveLength(1);
    expect(patches[0].upserts.map((c) => [c.id, c.ordinal, c.title])).toEqual([
      ['T-1', 5, 'Task 1'],
      ['T-2', 2, 'edited'],
    ]);
  });

  it('an unchanged reload posts no board message', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    t.posted.length = 0;
    await t.feed.load();
    expect(t.of('tasksPatched')).toHaveLength(0);
    expect(t.of('tasksUpdated')).toHaveLength(0);
  });

  it('a change posts only the changed and removed cards', async () => {
    const t = setup([task(1), task(2)]);
    await t.feed.load();
    t.setTasks([task(1, { title: 'new' })]);
    await t.feed.load();
    const [patch] = t.of('tasksPatched');
    expect(patch.upserts.map((c) => c.id)).toEqual(['T-1']);
    expect(patch.removedKeys).toEqual(['/b/t-2.md']);
  });

  it('One file changes', async () => {
    const t = setup(many);
    await t.feed.load();
    t.setTasks(many.map((c) => (c.id === 'T-7' ? { ...c, title: 'renamed' } : c)));
    await t.feed.load();
    const [patch] = t.of('tasksPatched');
    expect(patch.upserts.map((c) => [c.id, c.title])).toEqual([['T-7', 'renamed']]);
    expect(patch.removedKeys).toEqual([]);
  });

  it('Status change unblocks a dependent', async () => {
    const blocker = task(1, { status: 'Backlog' });
    const dependent = task(2, { status: 'Backlog', dependencies: ['T-1'] });
    const t = setup([blocker, dependent]);
    await t.feed.load();
    expect(t.of('tasksUpdated')[0].tasks[1].blockingDependencyIds).toEqual(['T-1']);
    t.setTasks([{ ...blocker, status: 'Done' }, dependent]);
    await t.feed.load();
    const [patch] = t.of('tasksPatched');
    const card = patch.upserts.find((c) => c.id === 'T-2');
    expect(card).toBeDefined();
    expect(card!.blockingDependencyIds).toBeUndefined();
  });

  it('the first load after reset() and a load asked full post the whole board', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    t.feed.reset();
    await t.feed.load();
    await t.feed.load({ full: true });
    expect(t.of('tasksUpdated')).toHaveLength(3);
  });

  it('a full request made while a load reads still posts the whole board', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    const release = t.hold();
    const first = t.feed.load();
    await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(2));
    const full = t.feed.load({ full: true });
    release();
    await Promise.all([first, full]);
    expect(t.of('tasksUpdated')).toHaveLength(2);
  });

  it('reset() while a load reads makes that load post the whole board', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    t.posted.length = 0;
    const release = t.hold();
    const first = t.feed.load();
    await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(2));
    t.feed.reset();
    const next = t.feed.load();
    release();
    await Promise.all([first, next]);
    expect(t.of('tasksUpdated')).toHaveLength(1);
    expect(t.of('tasksPatched')).toHaveLength(0);
  });

  it.each(['dashboard', 'docs', 'decisions'] as const)(
    'a load or write in %s mode reads and posts nothing',
    async (mode) => {
      const t = setup([task(1)], mode);
      await t.feed.noteWrite();
      expect(t.parser.getTasks).not.toHaveBeenCalled();
      expect(t.posted).toEqual([]);
    }
  );

  it('a load with no webview ready posts nothing, so the next load is full', async () => {
    const t = setup([task(1)]);
    t.state.ready = false;
    await t.feed.load();
    expect(t.posted).toEqual([]);
    t.state.ready = true;
    await t.feed.load();
    expect(t.of('tasksUpdated')).toHaveLength(1);
  });

  it('a load in another mode than the last post is full', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    t.state.mode = 'list';
    await t.feed.load();
    const full = t.of('tasksUpdated');
    expect(full).toHaveLength(2);
    expect(full[1].tasks[0].description).toBe('description 1');
  });

  it('load() resolves after the run it caused, also when it only queued one', async () => {
    const t = setup([task(1)]);
    await t.feed.load();
    const release = t.hold();
    const first = t.feed.load();
    await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(2));
    t.setTasks([task(1, { title: 'queued' })]);
    const queued = t.feed.load();
    release();
    await queued;
    expect(t.of('tasksPatched').at(-1)?.upserts[0].title).toBe('queued');
    await first;
  });

  it.each([
    ['kanban', 'getTasks', 'T-1'],
    ['list', 'getTasks', 'T-1'],
    ['drafts', 'getDrafts', 'T-900'],
    ['archived', 'getArchivedTasks', 'T-901'],
  ] as const)('%s loads with %s and posts the draft count', async (mode, loader, id) => {
    const t = setup([task(1)], mode);
    await t.feed.load();
    expect(t.parser[loader]).toHaveBeenCalled();
    expect(t.of('tasksUpdated')[0].tasks.map((c) => c.id)).toEqual([id]);
    expect(t.of('draftCountUpdated')).toEqual([{ type: 'draftCountUpdated', count: 1 }]);
  });
});

describe('BoardFeed load line', () => {
  afterEach(() => initLog(undefined));

  it('A load writes its line', async () => {
    const log = fakeLog();
    const t = setup([
      task(1, { status: 'Backlog' }),
      task(2, { status: 'Backlog' }),
      task(4, { status: 'Backlog' }),
      task(5, { status: 'In Progress' }),
    ]);
    await t.feed.load({ reason: 'watcher' });
    const lines = log.find('load', 'info');
    expect(lines).toHaveLength(1);
    const fields = log.fields(lines[0].line);
    expect(fields).toMatchObject({
      host: 'sidebar',
      mode: 'kanban',
      kind: 'full',
      reasons: ['watcher'],
      statuses: ['Backlog', 'In Progress', 'Done'],
      cards: 4,
      changed: 4,
    });
    expect(fields.counts).toContain('Backlog=3');
    expect(fields.counts).toContain('In Progress=1');
    expect(typeof fields.ms).toBe('number');
  });

  it('An unchanged load still writes its line', async () => {
    const log = fakeLog();
    const t = setup([task(1)]);
    await t.feed.load();
    t.posted.length = 0;
    await t.feed.load({ reason: 'timer' });
    expect(t.of('tasksPatched')).toHaveLength(0);
    expect(t.of('tasksUpdated')).toHaveLength(0);
    const last = log.fields(log.find('load').at(-1)!.line);
    expect(last).toMatchObject({ kind: 'patch', changed: 0, reasons: ['timer'] });
  });

  it('Two reasons merged into one load', async () => {
    const log = fakeLog();
    const t = setup([task(1)]);
    const release = t.hold();
    const first = t.feed.load({ reason: 'webview' });
    await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(1));
    const watcher = t.feed.load({ reason: 'watcher' });
    const focus = t.feed.load({ reason: 'focus' });
    release();
    await Promise.all([first, watcher, focus]);
    expect(t.parser.getTasks).toHaveBeenCalledTimes(2);
    const reasons = log.find('load').map((l) => log.fields(l.line).reasons);
    expect(reasons).toEqual([['webview'], ['watcher', 'focus']]);
  });

  it('The webview is gone during a failed load', async () => {
    const log = fakeLog();
    const t = setup([task(1)]);
    vi.mocked(t.parser.getStatuses).mockRejectedValueOnce(new Error('config gone'));
    const feed = new BoardFeed({
      host: () => 'editor',
      parser: () => t.parser,
      ready: () => true,
      mode: () => 'kanban',
      crossBranch: () => false,
      post: (m) => {
        if (m.type === 'error') throw new Error('webview disposed');
      },
      before: async () => {},
      after: () => {},
    });
    await expect(feed.load({ reason: 'watcher' })).resolves.toBeUndefined();
    const errors = log.lines.filter((l) => l.level === 'error').map((l) => log.fields(l.line));
    expect(errors.map((e) => e.message)).toEqual(['config gone', 'webview disposed']);
    expect(errors.every((e) => typeof e.stack === 'string')).toBe(true);
  });

  it('A load that throws posts its text as detail', async () => {
    const log = fakeLog();
    const t = setup([task(1)]);
    vi.mocked(t.parser.getStatuses).mockRejectedValueOnce(new Error('config.yml: bad indentation'));
    await t.feed.load({ reason: 'watcher' });
    expect(t.of('error')).toEqual([
      { type: 'error', message: 'Failed to load tasks', detail: 'config.yml: bad indentation' },
    ]);
    const [line] = log.find('error load tasks', 'error');
    expect(log.fields(line.line)).toMatchObject({
      host: 'sidebar',
      reasons: ['watcher'],
      message: 'config.yml: bad indentation',
    });
  });

  it('snapshot gives the posted card ids by status', async () => {
    const t = setup([task(1), task(2), task(3)]);
    expect(t.feed.snapshot()).toEqual({});
    await t.feed.load({ reason: 'webview' });
    expect(t.feed.snapshot()).toEqual({ Backlog: ['T-1', 'T-2'], Done: ['T-3'] });
    expect(t.feed.lastLoadAt).toBeTypeOf('number');
  });

  describe('re-read and lost messages', () => {
    const rereadWarnings = (log: ReturnType<typeof fakeLog>) => log.find('reread', 'warn');
    const moved = () => [task(1, { status: 'In Progress' }), task(2), task(3)];

    it('A change the watcher missed', async () => {
      const log = fakeLog();
      const t = setup([task(1), task(2), task(3)]);
      await t.feed.load({ reason: 'webview' });
      t.setTasks(moved());
      await t.feed.load({ reason: 'focus' });
      expect(
        t
          .of('tasksPatched')
          .at(-1)!
          .upserts.map((c) => c.id)
      ).toEqual(['T-1']);
      const [warning] = rereadWarnings(log);
      expect(log.fields(warning.line)).toEqual({
        host: 'sidebar',
        triggers: ['focus'],
        changed: 1,
      });
    });

    it('A re-read with no change', async () => {
      const log = fakeLog();
      const t = setup([task(1), task(2)]);
      await t.feed.load({ reason: 'webview' });
      const before = t.posted.length;
      await t.feed.load({ reason: 'timer' });
      expect(t.posted.length).toBe(before);
      expect(rereadWarnings(log)).toEqual([]);
    });

    it('A re-read merged with a watcher load', async () => {
      const log = fakeLog();
      const t = setup([task(1), task(2), task(3)]);
      await t.feed.load({ reason: 'webview' });
      const release = t.hold();
      const first = t.feed.load({ reason: 'command' });
      await vi.waitFor(() => expect(t.parser.getTasks).toHaveBeenCalledTimes(2));
      t.setTasks(moved());
      const watcher = t.feed.load({ reason: 'watcher' });
      const focus = t.feed.load({ reason: 'focus' });
      release();
      await Promise.all([first, watcher, focus]);
      expect(
        t
          .of('tasksPatched')
          .at(-1)!
          .upserts.map((c) => c.id)
      ).toEqual(['T-1']);
      expect(rereadWarnings(log)).toEqual([]);
    });

    it('A patch the webview did not get', async () => {
      const log = fakeLog();
      const t = setup([task(1), task(2), task(3)], 'kanban', (m) => m.type !== 'tasksPatched');
      await t.feed.load({ reason: 'webview' });
      t.setTasks(moved());
      await t.feed.load({ reason: 'watcher' });
      await vi.waitFor(() =>
        expect(log.find('load message not delivered', 'warn')).toHaveLength(1)
      );
      expect(log.fields(log.find('load message not delivered')[0].line).type).toBe('tasksPatched');
      await t.feed.load({ reason: 'watcher' });
      expect(t.of('tasksUpdated')).toHaveLength(2);
    });

    it('A post result for a webview replaced since is ignored', async () => {
      const log = fakeLog();
      let answer!: (delivered: boolean) => void;
      const t = setup([task(1)]);
      const feed = new BoardFeed({
        host: () => 'sidebar',
        parser: () => t.parser,
        ready: () => true,
        mode: () => 'kanban',
        crossBranch: () => false,
        post: (m) =>
          m.type === 'tasksUpdated' && !answer
            ? new Promise<boolean>((r) => (answer = r))
            : Promise.resolve(true),
        before: async () => {},
        after: () => {},
      });
      await feed.load({ reason: 'webview' });
      feed.reset();
      await feed.load({ reason: 'webview' });
      answer(false);
      await new Promise((r) => setTimeout(r));
      expect(log.find('load message not delivered')).toEqual([]);
      expect(feed.snapshot()).toEqual({ Backlog: ['T-1'] });
    });

    it('Statuses the webview did not get', async () => {
      let lose = true;
      const t = setup([task(1)], 'kanban', (m) => !(m.type === 'statusesUpdated' && lose));
      await t.feed.load({ reason: 'webview' });
      lose = false;
      await vi.waitFor(() => expect(t.feed.snapshot()).toEqual({}));
      await t.feed.load({ reason: 'timer' });
      expect(t.of('statusesUpdated')).toHaveLength(2);
    });
  });
});
