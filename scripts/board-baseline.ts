/**
 * Headless board load bench: the real BacklogParser and TasksController.refresh()
 * on a real board, cold then warm, with a stub `vscode` module. Prints the perf
 * load lines; `--payload <file>` also saves the board messages for the render spec.
 * Usage: bun scripts/board-baseline.ts <projectRoot> [--payload <file>]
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

const [root, flag, payloadFile] = process.argv.slice(2);
if (!root) throw new Error('usage: bun scripts/board-baseline.ts <projectRoot> [--payload <file>]');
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

await controller.refresh(); // cold: empty parser cache
const cold = posted.slice();
posted.length = 0;
await controller.refresh(); // warm: mtime cache hit

const lines = fs
  .readFileSync(log, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
fs.rmSync(log);
const tasks = cold.find((m) => m.type === 'tasksUpdated')!.tasks as Array<Record<string, unknown>>;
const byStatus = new Map<string, number>();
for (const t of tasks) byStatus.set(String(t.status), (byStatus.get(String(t.status)) ?? 0) + 1);
console.log(
  JSON.stringify({ cold: lines[0], warm: lines[1], byStatus: Object.fromEntries(byStatus) })
);
if (flag === '--payload' && payloadFile) {
  const keep = ['statusesUpdated', 'milestonesUpdated', 'configUpdated', 'tasksUpdated'];
  fs.writeFileSync(payloadFile, JSON.stringify(cold.filter((m) => keep.includes(m.type))));
}
