import type { BacklogParser } from '../core/BacklogParser';
import type { ExtensionMessage, Task } from '../core/types';
import { buildBoardTasks, diffBoard } from '../core/boardPayload';
import { perfEnabled, perfLog } from '../core/perfLog';
import { log } from '../core/log';
import { byStatus } from '../core/boardDump';
import { postLoadError } from './loadError';
import type { TasksViewMode } from './TasksController';

export type BoardMode = 'kanban' | 'list' | 'drafts' | 'archived';
export const BOARD_MODES: readonly TasksViewMode[] = ['kanban', 'list', 'drafts', 'archived'];

/** The tasks a board mode shows. */
export function loadBoardTasks(
  parser: BacklogParser,
  mode: BoardMode,
  crossBranch: boolean
): Promise<Task[]> {
  if (mode === 'archived') return parser.getArchivedTasks();
  if (mode === 'drafts') return parser.getDrafts();
  if (crossBranch) return parser.getTasksWithCrossBranch();
  return parser.getTasks();
}

/** The reasons of a re-read with no file event. */
const REREAD_REASONS: readonly LoadReason[] = ['focus', 'visible', 'timer'];

/** Why a load was asked for; a run names every reason merged into it. */
export type LoadReason =
  | 'watcher'
  | 'write'
  | 'webview'
  | 'command'
  | 'mode'
  | 'config'
  | 'switch'
  | 'preview'
  | 'focus'
  | 'visible'
  | 'timer';

export interface BoardFeedDeps {
  /** The webview host, named in the log. */
  host(): 'sidebar' | 'editor';
  parser(): BacklogParser | undefined;
  /** False while no webview listens: a load then posts nothing and records nothing. */
  ready(): boolean;
  mode(): TasksViewMode;
  crossBranch(): boolean;
  /** VS Code's `postMessage`: resolves false when the webview did not get the message. */
  post(message: ExtensionMessage): Thenable<boolean> | void;
  /** Posts the controller's side messages through `side`, before the tasks are read. */
  before(side: (message: ExtensionMessage) => void): Promise<void>;
  after(): void;
}

/**
 * Board loads for one webview, one at a time. A load posts the whole board (`tasksUpdated`)
 * on the first post, after `reset()`, on a mode change or when asked; else only the cards
 * that changed (`tasksPatched`). A load that a write overtook reads again before posting.
 */
export class BoardFeed {
  private lastPosted = new Map<string, string>();
  private lastSide = new Map<string, string>();
  private profile: BoardMode | undefined;
  private writeSeq = 0;
  private running = false;
  private again = false;
  private forceFull = false;
  private waiters: Array<() => void> = [];
  private reasons = new Set<LoadReason>();
  private generation = 0;
  /** When the last load finished, for the dump. */
  lastLoadAt: number | undefined;

  constructor(private readonly deps: BoardFeedDeps) {}

  /** Resolves after the run this call caused has posted, or found nothing to post. */
  load(opts: { full?: boolean; reason?: LoadReason } = {}): Promise<void> {
    if (opts.full) this.forceFull = true;
    this.reasons.add(opts.reason ?? 'command');
    const done = new Promise<void>((resolve) => this.waiters.push(resolve));
    if (this.running) this.again = true;
    else void this.loop();
    return done;
  }

  /** A write finished: loads still reading the old files post nothing, a new load follows. */
  noteWrite(): Promise<void> {
    this.writeSeq++;
    return this.load({ reason: 'write' });
  }

  /** The ids of the cards last posted, by status. */
  snapshot(): Record<string, string[]> {
    return byStatus(
      [...this.lastPosted.values()].map(
        (json) => JSON.parse(json) as { id: string; status: string }
      )
    );
  }

  /** A new webview: the next load posts the whole board and every side message. */
  reset(): void {
    this.generation++;
    this.lastPosted = new Map();
    this.lastSide = new Map();
    this.profile = undefined;
  }

  private async loop(): Promise<void> {
    this.running = true;
    try {
      do {
        this.again = false;
        const waiters = this.waiters;
        this.waiters = [];
        const reasons = [...this.reasons];
        this.reasons = new Set();
        try {
          await this.run(reasons);
        } catch (error) {
          postLoadError(this.deps.post, 'tasks', error, { host: this.deps.host(), reasons });
        } finally {
          waiters.forEach((resolve) => resolve());
        }
      } while (this.again);
    } finally {
      this.running = false;
    }
  }

  private async run(reasons: LoadReason[]): Promise<void> {
    const parser = this.deps.parser();
    if (!parser) return;
    for (;;) {
      const seq = this.writeSeq;
      const start = performance.now();
      const viewMode = this.deps.mode();
      if (!this.deps.ready() || !BOARD_MODES.includes(viewMode)) return;
      const mode = viewMode as BoardMode;
      // Decided after the reads, so a reset() or a full request made meanwhile still counts.
      const decided: { full?: boolean } = {};
      const side = (message: ExtensionMessage) =>
        this.side(message, decided.full ?? (this.forceFull || this.profile !== mode));
      await this.deps.before(side);
      const [tasks, statuses, milestones, draftCount, completed, archived] = await Promise.all([
        this.loader(parser, mode),
        parser.getStatuses(),
        parser.getMilestones(),
        mode !== 'drafts' ? parser.getDrafts().then((d) => d.length) : Promise.resolve(0),
        parser.getCompletedTasks(),
        parser.getArchivedTasks(),
      ]);
      if (seq !== this.writeSeq || this.deps.mode() !== mode) continue;
      const full = (decided.full = this.forceFull || this.profile !== mode);
      this.forceFull = false;

      const cards = buildBoardTasks(tasks, {
        doneStatus: statuses[statuses.length - 1] ?? 'Done',
        completedIds: new Set(completed.map((t) => t.id)),
        archivedIds: new Set(archived.map((t) => t.id)),
        withDescription: mode !== 'kanban',
      });
      side({ type: 'statusesUpdated', statuses });
      side({ type: 'milestonesUpdated', milestones });
      this.profile = mode;
      const changed = this.postCards(cards, full, start);
      this.logLoad({ mode, reasons, full, changed, start }, cards, statuses);
      if (!full && changed > 0 && reasons.every((r) => REREAD_REASONS.includes(r)))
        log.warn('reread found changed cards a file event did not report', {
          host: this.deps.host(),
          triggers: reasons,
          changed,
        });
      this.deps.after();
      side({ type: 'draftCountUpdated', count: mode === 'drafts' ? tasks.length : draftCount });
      return;
    }
  }

  private loader(parser: BacklogParser, mode: BoardMode): Promise<Task[]> {
    return loadBoardTasks(parser, mode, this.deps.crossBranch());
  }

  /** Posts the board or its diff; returns the number of changed cards. */
  private postCards(cards: ReturnType<typeof buildBoardTasks>, full: boolean, start: number) {
    const { upserts, removedKeys, nextMap } = diffBoard(full ? new Map() : this.lastPosted, cards);
    this.lastPosted = nextMap;
    const empty = !full && upserts.length === 0 && removedKeys.length === 0;
    const changed = full ? cards.length : upserts.length + removedKeys.length;
    const perf = perfEnabled();
    const message: ExtensionMessage = full
      ? { type: 'tasksUpdated', tasks: cards }
      : { type: 'tasksPatched', upserts, removedKeys };
    if (!empty) this.post(perf ? { ...message, perf } : message);
    if (perf) {
      // A load whose diff is empty posts nothing and logs 0 bytes
      const bytes = empty ? 0 : Buffer.byteLength(JSON.stringify(message));
      const kind = full ? 'full' : 'patch';
      perfLog('load', { kind, ms: performance.now() - start, bytes, cards: cards.length, changed });
    }
    return changed;
  }

  /** A message of the feed; one the webview did not get makes the next load send everything. */
  private post(message: ExtensionMessage): void {
    // A result for a webview the feed was reset from since (hidden, replaced) is not this one's
    const generation = this.generation;
    const lost = (error?: unknown) => {
      if (generation !== this.generation) return;
      log.warn('load message not delivered, the next load sends everything', {
        host: this.deps.host(),
        type: message.type,
        ...(error === undefined ? {} : { error: String(error) }),
      });
      this.reset();
    };
    this.deps.post(message)?.then((delivered) => {
      if (delivered === false) lost();
    }, lost);
  }

  /** The `load` line: why the load ran and what it found, also when it posted nothing. */
  private logLoad(
    run: { mode: BoardMode; reasons: LoadReason[]; full: boolean; changed: number; start: number },
    cards: ReturnType<typeof buildBoardTasks>,
    statuses: string[]
  ): void {
    this.lastLoadAt = Date.now();
    const counts = new Map<string, number>(statuses.map((s) => [s, 0]));
    for (const card of cards) counts.set(card.status, (counts.get(card.status) ?? 0) + 1);
    log.info('load', {
      host: this.deps.host(),
      mode: run.mode,
      kind: run.full ? 'full' : 'patch',
      reasons: run.reasons,
      counts: [...counts].map(([status, n]) => `${status}=${n}`).join(', '),
      statuses,
      cards: cards.length,
      changed: run.changed,
      ms: Math.round(performance.now() - run.start),
    });
  }

  /** A side message goes out on a full load, else only when it changed since the last post. */
  private side(message: ExtensionMessage, full: boolean): void {
    const json = JSON.stringify(message);
    if (!full && this.lastSide.get(message.type) === json) return;
    this.lastSide.set(message.type, json);
    this.post(message);
  }
}
