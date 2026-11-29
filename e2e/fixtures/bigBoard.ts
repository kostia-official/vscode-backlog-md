/** Slim board tasks like the host posts for the kanban: no body fields. */
export interface SlimTask {
  id: string;
  title: string;
  status: string;
  labels: string[];
  assignee: string[];
  dependencies: string[];
  filePath: string;
  ordinal?: number;
  doneAt?: string;
  milestone?: string;
  description?: string;
}

export const STATUSES = ['Backlog', 'In Progress', 'Done'];

const BASE = Date.UTC(2026, 0, 1);

/** Done task n (1 = newest): one hour older per step. */
export function doneTask(n: number, extra: Partial<SlimTask> = {}): SlimTask {
  return {
    id: `DONE-${n}`,
    title: `Done task ${n}`,
    status: 'Done',
    labels: [],
    assignee: [],
    dependencies: [],
    filePath: `/b/done-${n}.md`,
    doneAt: new Date(BASE - n * 3_600_000).toISOString(),
    ...extra,
  };
}

export function openTask(n: number, extra: Partial<SlimTask> = {}): SlimTask {
  return {
    id: `OPEN-${n}`,
    title: `Open task ${n}`,
    status: n % 2 ? 'Backlog' : 'In Progress',
    labels: [],
    assignee: [],
    dependencies: [],
    filePath: `/b/open-${n}.md`,
    ordinal: n * 1000,
    ...extra,
  };
}

export function bigBoard(done: number, open: number): SlimTask[] {
  return [
    ...Array.from({ length: done }, (_, i) => doneTask(i + 1)),
    ...Array.from({ length: open }, (_, i) => openTask(i + 1)),
  ];
}
