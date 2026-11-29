import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BacklogParser } from '../../core/BacklogParser';

vi.mock('fs', async () => {
  const actual = await vi.importActual<typeof import('fs')>('fs');
  return { ...actual, readdirSync: vi.fn(actual.readdirSync) };
});

const readdir = vi.mocked(fs.readdirSync);
let root: string;

function write(folder: string, file: string, id: string, title: string): string {
  const dir = path.join(root, folder);
  fs.mkdirSync(dir, { recursive: true });
  const filePath = path.join(dir, file);
  fs.writeFileSync(filePath, `---\nid: ${id}\ntitle: ${title}\nstatus: To Do\n---\n`);
  return filePath;
}

async function scanAll(
  parser: BacklogParser,
  order = ['tasks', 'drafts', 'completed', 'archive/tasks']
) {
  for (const folder of order) await parser.getTasksFromFolder(folder);
}

describe('BacklogParser id index', () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'parser-index-'));
    write('tasks', 'task-1 - One.md', 'TASK-1', 'One');
    write('tasks', 'task-2 - Two.md', 'TASK-2', 'Two');
    readdir.mockClear();
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it('getTask after a scan reads one file and lists no folder', async () => {
    const parser = new BacklogParser(root);
    await scanAll(parser);
    readdir.mockClear();
    const task = await parser.getTask('TASK-2');
    expect(task?.title).toBe('Two');
    expect(task?.folder).toBe('tasks');
    expect(readdir.mock.calls.filter(([p]) => String(p).startsWith(root))).toHaveLength(0);
  });

  it('a renamed file falls back to the scan', async () => {
    const parser = new BacklogParser(root);
    await scanAll(parser);
    fs.renameSync(
      path.join(root, 'tasks', 'task-2 - Two.md'),
      path.join(root, 'tasks', 'task-2 - Renamed.md')
    );
    expect((await parser.getTask('TASK-2'))?.filePath).toBe(
      path.join(root, 'tasks', 'task-2 - Renamed.md')
    );
  });

  it('a deleted file falls back to the scan and finds nothing', async () => {
    const parser = new BacklogParser(root);
    await scanAll(parser);
    fs.rmSync(path.join(root, 'tasks', 'task-2 - Two.md'));
    expect(await parser.getTask('TASK-2')).toBeUndefined();
  });

  it('a file whose id changed falls back to the scan', async () => {
    const parser = new BacklogParser(root);
    await scanAll(parser);
    write('tasks', 'task-2 - Two.md', 'TASK-9', 'Now nine');
    write('tasks', 'task-22 - Moved.md', 'TASK-2', 'Moved');
    expect((await parser.getTask('TASK-2'))?.title).toBe('Moved');
  });

  it('a file with the id added to an earlier folder after the scan wins', async () => {
    write('archive/tasks', 'task-5 - Old.md', 'TASK-5', 'Archived');
    const parser = new BacklogParser(root);
    await scanAll(parser);
    expect((await parser.getTask('TASK-5'))?.title).toBe('Archived');
    write('tasks', 'task-5 - New.md', 'TASK-5', 'Active');
    expect((await parser.getTask('TASK-5'))?.title).toBe('Active');
  });

  it.each([
    ['tasks first', ['tasks', 'drafts', 'completed', 'archive/tasks']],
    ['archive first', ['archive/tasks', 'completed', 'drafts', 'tasks']],
  ])('same id in tasks/ and archive/tasks/ resolves to tasks/ (%s)', async (_name, order) => {
    write('archive/tasks', 'task-1 - Old.md', 'TASK-1', 'Archived copy');
    const parser = new BacklogParser(root);
    await scanAll(parser, order);
    const task = await parser.getTask('TASK-1');
    expect(task?.title).toBe('One');
    expect(task?.folder).toBe('tasks');
  });
});
