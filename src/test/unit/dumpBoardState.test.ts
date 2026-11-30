import { describe, it, expect, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BacklogParser } from '../../core/BacklogParser';
import { dumpBoardState, type DumpBoardDeps } from '../../commands/dumpBoardState';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

const dirs: string[] = [];

function board() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd996-dump-'));
  dirs.push(root);
  const backlogPath = path.join(root, 'backlog');
  const tasks = path.join(backlogPath, 'tasks');
  fs.mkdirSync(tasks, { recursive: true });
  fs.writeFileSync(path.join(backlogPath, 'config.yml'), 'statuses: ["To Do", "Done"]\n');
  fs.writeFileSync(
    path.join(tasks, 'task-1 - one.md'),
    '---\nid: TASK-1\ntitle: One\nstatus: To Do\n---\n'
  );
  fs.writeFileSync(path.join(tasks, 'notes.md'), 'no frontmatter\n');
  const parser = new BacklogParser(backlogPath, undefined, root);
  const deps: DumpBoardDeps = {
    root: () => ({ backlogPath, projectRoot: root }),
    parser: () => parser,
    hosts: [
      {
        dump: async () => ({
          kind: 'sidebar' as const,
          mode: 'kanban',
          crossBranch: false,
          extension: {},
        }),
      },
      { dump: async () => undefined },
    ],
    patterns: () => [],
    lastWatch: () => undefined,
  };
  return { parser, deps, file: path.join(tasks, 'task-1 - one.md') };
}

describe('dumpBoardState', () => {
  afterEach(() => {
    initLog(undefined);
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('The live cache is kept', async () => {
    const log = fakeLog();
    const t = board();
    const [before] = await t.parser.getTasks();
    fs.writeFileSync(t.file, '---\nid: TASK-1\ntitle: One\nstatus: Done\n---\n');
    fs.utimesSync(t.file, new Date(), new Date(Date.now() + 5000));
    await dumpBoardState(t.deps);
    expect(t.parser.cachedTasks()).toEqual([before]);
    expect(t.parser.cachedTasks()[0]).toBe(before);
    expect(log.find('dump   To Do:')[0].line).toBe(
      'dump   To Do: extension=0 webview=no reply parser=1 disk=0'
    );
  });

  it('A failed host dump is logged and the rest still prints', async () => {
    const log = fakeLog();
    const t = board();
    t.deps.hosts.push({ dump: () => Promise.reject(new Error('panel gone')) });
    await dumpBoardState(t.deps);
    expect(log.find('error dump host', 'error')).toHaveLength(1);
    expect(log.find('dump host', 'info')).toHaveLength(1);
    expect(log.channel.show).toHaveBeenCalled();
  });

  it('The dump opens the log', async () => {
    const log = fakeLog();
    const t = board();
    await t.parser.getTasks();
    await dumpBoardState(t.deps);
    expect(log.channel.show).toHaveBeenCalled();
    expect(log.find('dump host', 'info')).toHaveLength(1);
    expect(log.find('dump   To Do:', 'info')[0].line).toBe(
      'dump   To Do: extension=0 webview=no reply parser=1 disk=1'
    );
    expect(log.find('dump files with no task', 'info')[0].line).toBe(
      'dump files with no task: notes.md'
    );
  });
});
