import { boardKey, isReadOnlyTask, type BoardTask } from '../../core/types';

/** What a drop asked for, shown until server data for that task matches it or the write fails. */
export interface Pending {
  status: string;
  ordinal?: number;
  doneAt?: string;
}

export interface BoardState {
  /** Server cards by `boardKey`: a cross-branch load can hold one id more than once. */
  byKey: Map<string, BoardTask>;
  /** Drops by task id; they apply to the editable (local) card of that id. */
  pending: Map<string, Pending>;
  /** The last configured status: the Done column that is shown a page at a time. */
  doneStatus: string;
  doneShown: number;
}

export const DONE_PAGE = 50;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function initialBoard(): BoardState {
  return { byKey: new Map(), pending: new Map(), doneStatus: 'Done', doneShown: DONE_PAGE };
}

export function setDoneStatus(state: BoardState, statuses: string[]): BoardState {
  const doneStatus = statuses[statuses.length - 1] ?? state.doneStatus;
  return doneStatus === state.doneStatus ? state : { ...state, doneStatus };
}

function show(task: BoardTask, pending: Map<string, Pending>): BoardTask {
  const p = isReadOnlyTask(task) ? undefined : pending.get(task.id);
  return p ? { ...task, ...p } : task;
}

function editable(byKey: Map<string, BoardTask>, id: string): BoardTask | undefined {
  for (const t of byKey.values()) if (t.id === id && !isReadOnlyTask(t)) return t;
  return undefined;
}

/** Server data with the pending drops applied; cards with no pending drop keep their object. */
export function visibleTasks(state: BoardState): BoardTask[] {
  return [...state.byKey.values()].map((t) => show(t, state.pending));
}

/**
 * The next state: drops pending entries that server data now matches, and adds one shown
 * Done card per card that turned Done on screen, so the new top card hides no shown card.
 */
function next(
  prev: BoardState,
  byKey: Map<string, BoardTask>,
  pending: Map<string, Pending>
): BoardState {
  pending = new Map(pending);
  for (const [id, p] of pending) {
    const task = editable(byKey, id);
    const ordinalOk = p.ordinal === undefined || task?.ordinal === p.ordinal;
    if (task && same(task.status, p.status) && ordinalOk) pending.delete(id);
  }
  let turnedDone = 0;
  for (const [key, task] of byKey) {
    const before = prev.byKey.get(key);
    if (!before) continue;
    const wasDone = same(show(before, prev.pending).status, prev.doneStatus);
    if (!wasDone && same(show(task, pending).status, prev.doneStatus)) turnedDone++;
  }
  return { ...prev, byKey, pending, doneShown: prev.doneShown + turnedDone };
}

export function applyFull(state: BoardState, tasks: BoardTask[]): BoardState {
  return next(state, new Map(tasks.map((t) => [boardKey(t), t])), state.pending);
}

export function applyPatch(
  state: BoardState,
  upserts: BoardTask[],
  removedKeys: string[]
): BoardState {
  const byKey = new Map(state.byKey);
  for (const key of removedKeys) byKey.delete(key);
  for (const t of upserts) byKey.set(boardKey(t), t);
  return next(state, byKey, state.pending);
}

/** A drop: each update keeps its task's shown status unless it names a new one. */
export function setPending(
  state: BoardState,
  updates: Array<{ taskId: string; status?: string; ordinal?: number }>
): BoardState {
  const pending = new Map(state.pending);
  for (const u of updates) {
    const task = editable(state.byKey, u.taskId);
    if (!task) continue;
    const status = u.status ?? show(task, state.pending).status;
    const entry: Pending = { status };
    if (u.ordinal !== undefined) entry.ordinal = u.ordinal;
    if (same(status, state.doneStatus) && !same(task.status, status)) {
      entry.doneAt = new Date().toISOString();
    }
    pending.set(u.taskId, entry);
  }
  return next(state, state.byKey, pending);
}

export function clearPending(state: BoardState, ids: string[]): BoardState {
  const pending = new Map(state.pending);
  for (const id of ids) pending.delete(id);
  return { ...state, pending };
}

export function showMoreDone(state: BoardState): BoardState {
  return { ...state, doneShown: state.doneShown + DONE_PAGE };
}
