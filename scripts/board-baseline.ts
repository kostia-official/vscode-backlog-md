/**
 * Headless board load bench: the real BacklogParser and TasksController.refresh() on a board
 * with a stub `vscode` module: cold full, warm full, warm unchanged, and with `--patch` one
 * task title edited (written to the board, then restored). Prints the perf load lines and the
 * warm time of each parser read; `--payload <file>` saves the board messages for the render spec.
 * Usage: bun scripts/board-baseline.ts <projectRoot> [--payload <file>] [--patch]
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Any property, call or `new` on the stub returns the stub; settings read their defaults.
const stub: unknown = new Proxy(function () {}, {
  get: (_t, key) => (key === 'then' ? undefined : stub),
  apply: () => stub,
  construct: () => stub as object,
});
Bun.plugin({
  name: 'vscode-stub',
  setup(build) {
    const config = { get: (_key: string, fallback: unknown) => fallback };
    const workspace = { getConfiguration: () => config, workspaceFolders: [] };
    const names = ['window', 'commands', 'Uri', 'EventEmitter', 'ViewColumn', 'Disposable'];
    const exports = Object.fromEntries(names.map((n) => [n, stub]));
    build.module('vscode', () => ({ exports: { ...exports, workspace }, loader: 'object' }));
  },
});

const [root, ...flags] = process.argv.slice(2);
if (!root)
  throw new Error(
    'usage: bun scripts/board-baseline.ts <projectRoot> [--payload <file>] [--patch]'
  );
const payloadFile = flags.includes('--payload') ? flags[flags.indexOf('--payload') + 1] : undefined;
const log = path.join(os.tmpdir(), `board-baseline-${process.pid}.jsonl`);
process.env.BACKLOG_PERF_LOG = log;

const { resolveBacklogDirectory } = await import('../src/core/resolveBacklogDirectory');
const { BacklogParser } = await import('../src/core/BacklogParser');
const { TasksController } = await import('../src/providers/TasksController');

const dir = resolveBacklogDirectory(root);
if (!dir.backlogPath) throw new Error(`no board under ${root}`);
const parser = new BacklogParser(dir.backlogPath, dir.configPath ?? undefined, dir.projectRoot);
const posted: Array<{ type: string; [k: string]: unknown }> = [];
const host = {
  kind: 'editor' as const,
  isReady: () => true,
  postMessage: (m: never) => posted.push(m),
};
const state = new Map<string, unknown>();
const context = { globalState: { get: (k: string) => state.get(k), update: async () => {} } };
const controller = new TasksController(host, parser, context as never);

await controller.refresh(); // cold: empty parser cache, full post
const cold = posted.slice();
await controller.refresh({ full: true }); // warm full: mtime cache hit
await controller.refresh(); // warm patch, nothing changed

const tasks = cold.find((m) => m.type === 'tasksUpdated')!.tasks as Array<Record<string, unknown>>;
if (flags.includes('--patch')) {
  const target = tasks.find((t) => t.status === 'Backlog')!;
  const file = String(target.filePath);
  const before = fs.readFileSync(file, 'utf8');
  try {
    fs.writeFileSync(file, before.replace(/^title: (.*)$/m, 'title: $1 (bench)'));
    await controller.refresh(); // one task file changed
  } finally {
    fs.writeFileSync(file, before);
  }
}

// Warm time of each read of a load, to see which scans dominate
const reads: Record<string, () => Promise<unknown>> = {
  getTasks: () => parser.getTasks(),
  getDrafts: () => parser.getDrafts(),
  getCompletedTasks: () => parser.getCompletedTasks(),
  getArchivedTasks: () => parser.getArchivedTasks(),
  getStatuses: () => parser.getStatuses(),
  getMilestones: () => parser.getMilestones(),
  getConfig: () => parser.getConfig(),
};
const readMs: Record<string, number> = {};
for (const [name, read] of Object.entries(reads)) {
  const start = performance.now();
  await read();
  readMs[name] = Math.round((performance.now() - start) * 10) / 10;
}

const lines = fs
  .readFileSync(log, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
fs.rmSync(log);
const byStatus = new Map<string, number>();
for (const t of tasks) byStatus.set(String(t.status), (byStatus.get(String(t.status)) ?? 0) + 1);
const [coldLine, warmLine, unchangedLine, patchLine] = lines;
console.log(
  JSON.stringify({
    cold: coldLine,
    warm: warmLine,
    unchanged: unchangedLine,
    patch: patchLine,
    readMs,
    byStatus: Object.fromEntries(byStatus),
  })
);
if (payloadFile) {
  const keep = ['statusesUpdated', 'milestonesUpdated', 'configUpdated', 'tasksUpdated'];
  fs.writeFileSync(payloadFile, JSON.stringify(cold.filter((m) => keep.includes(m.type))));
}
