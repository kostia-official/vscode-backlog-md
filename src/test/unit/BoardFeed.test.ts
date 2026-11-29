import { describe, it, expect, vi } from 'vitest';
import { BoardFeed } from '../../providers/BoardFeed';
import type { BacklogParser } from '../../core/BacklogParser';
import type { ExtensionMessage, Task } from '../../core/types';
import type { TasksViewMode } from '../../providers/TasksController';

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

function setup(initial: Task[], mode: TasksViewMode = 'kanban') {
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
    parser: () => parser,
    ready: () => state.ready,
    mode: () => state.mode,
    crossBranch: () => false,
    post: (m) => posted.push(m),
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
