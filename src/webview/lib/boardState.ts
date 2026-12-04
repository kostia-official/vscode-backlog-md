import { boardKey, isReadOnlyTask, type BoardTask } from './types';

/**
 * What a drop asked for, shown until server data matches it, the write fails, or server data
 * arrives after the host confirmed the write. `drop` names the drop, so a failure undoes all of it.
 */
export interface Pending {
  status: string;
  ordinal?: number;
  doneAt?: string;
  drop: string;
  confirmed?: boolean;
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
  pending: Map<string, Pending>,
  fromServer: boolean
): BoardState {
  pending = new Map(pending);
  for (const [id, p] of pending) {
    const task = editable(byKey, id);
    const ordinalOk = p.ordinal === undefined || task?.ordinal === p.ordinal;
    const matched = task && same(task.status, p.status) && ordinalOk;
    if (matched || (fromServer && p.confirmed)) pending.delete(id);
  }
  // Subtasks are not on the board; cards a label filter hides still count (the filter is not here)
  let turnedDone = 0;
  for (const [key, task] of byKey) {
    const before = prev.byKey.get(key);
    if (!before || task.parentTaskId) continue;
    const wasDone = same(show(before, prev.pending).status, prev.doneStatus);
    if (!wasDone && same(show(task, pending).status, prev.doneStatus)) turnedDone++;
  }
  return { ...prev, byKey, pending, doneShown: prev.doneShown + turnedDone };
}

export function applyFull(state: BoardState, tasks: BoardTask[]): BoardState {
  return next(state, new Map(tasks.map((t) => [boardKey(t), t])), state.pending, true);
}

export function applyPatch(
  state: BoardState,
  upserts: BoardTask[],
  removedKeys: string[]
): BoardState {
  const byKey = new Map(state.byKey);
  for (const key of removedKeys) byKey.delete(key);
  for (const t of upserts) byKey.set(boardKey(t), t);
  return next(state, byKey, state.pending, true);
}

/** A drop: each update keeps its task's shown status unless it names a new one. */
export function setPending(
  state: BoardState,
  updates: Array<{ taskId: string; status?: string; ordinal?: number }>
): BoardState {
  const pending = new Map(state.pending);
  const drop = updates[0]?.taskId ?? '';
  for (const u of updates) {
    const task = editable(state.byKey, u.taskId);
    if (!task) continue;
    const status = u.status ?? show(task, state.pending).status;
    const entry: Pending = { status, drop };
    if (u.ordinal !== undefined) entry.ordinal = u.ordinal;
    if (same(status, state.doneStatus) && !same(task.status, status)) {
      entry.doneAt = new Date().toISOString();
    }
    pending.set(u.taskId, entry);
  }
  return next(state, state.byKey, pending, false);
}

function dropsOf(state: BoardState, ids: string[]): Set<string> {
  return new Set(ids.flatMap((id) => state.pending.get(id)?.drop ?? []));
}

/** A failed write: every card of the drops these ids belong to goes back to server data. */
export function clearPending(state: BoardState, ids: string[]): BoardState {
  const drops = dropsOf(state, ids);
  const pending = new Map([...state.pending].filter(([, p]) => !drops.has(p.drop)));
  return { ...state, pending };
}

/**
 * The host wrote `written` for this id: its drop's next server data wins, matching or not.
 * A success for an earlier write of the same card (other values) confirms nothing.
 */
export function confirmPending(
  state: BoardState,
  taskId: string,
  written: { status?: string; ordinal?: number } = {}
): BoardState {
  const p = state.pending.get(taskId);
  if (!p) return state;
  if (written.status !== undefined && !same(written.status, p.status)) return state;
  if (written.ordinal !== undefined && written.ordinal !== p.ordinal) return state;
  const pending = new Map(
    [...state.pending].map(([id, e]) => [id, e.drop === p.drop ? { ...e, confirmed: true } : e])
  );
  return { ...state, pending };
}

export function showMoreDone(state: BoardState): BoardState {
  return { ...state, doneShown: state.doneShown + DONE_PAGE };
}

/** The board and list search: any part of the id (`D-123`, `123`) or the title, case ignored. */
export function matchesSearch(task: { id: string; title: string }, query: string): boolean {
  const q = query.trim().toLowerCase();
  return !q || task.id.toLowerCase().includes(q) || task.title.toLowerCase().includes(q);
}
