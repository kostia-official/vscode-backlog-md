import { describe, it, expect, vi, afterEach } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { BacklogParser } from '../../core/BacklogParser';
import { watchTaskHome } from '../../core/taskHomeWatch';
import { initLog } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

const dirs: string[] = [];

function board(config: string) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd996-taskhome-'));
  dirs.push(root);
  const backlog = path.join(root, 'backlog');
  fs.mkdirSync(backlog);
  const configPath = path.join(backlog, 'config.yml');
  fs.writeFileSync(configPath, config);
  const parser = new BacklogParser(backlog, undefined, root);
  return { root, configPath, parser, watcher: { addPattern: vi.fn() } };
}

describe('watchTaskHome', () => {
  afterEach(() => {
    initLog(undefined);
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  it('Config empty at activation', async () => {
    const log = fakeLog();
    const t = board('');
    await watchTaskHome(t.watcher, t.parser, () => true);
    expect(t.watcher.addPattern).not.toHaveBeenCalled();
    expect(log.find('watch task_home not added', 'warn')).toHaveLength(1);

    // The content comes back; the next board load reads the config through the parser.
    fs.writeFileSync(t.configPath, 'task_home: tasks-management/{id}-{slug}\n');
    fs.utimesSync(t.configPath, new Date(), new Date(Date.now() + 5000));
    await t.parser.getConfig();
    expect(t.watcher.addPattern).toHaveBeenCalledWith(t.root, 'tasks-management/*-*');
    expect(log.find('watch task_home added', 'info')).toHaveLength(1);

    fs.utimesSync(t.configPath, new Date(), new Date(Date.now() + 10000));
    await t.parser.getConfig();
    expect(t.watcher.addPattern).toHaveBeenCalledTimes(1);
    expect(log.find('watch task_home not added')).toHaveLength(1);
  });

  it('adds the watch at once when the config has task_home', async () => {
    const t = board('task_home: tm/{id}\n');
    await watchTaskHome(t.watcher, t.parser, () => true);
    expect(t.watcher.addPattern).toHaveBeenCalledTimes(1);
  });

  it('adds nothing to a watcher that was replaced', async () => {
    const t = board('task_home: tm/{id}\n');
    await watchTaskHome(t.watcher, t.parser, () => false);
    expect(t.watcher.addPattern).not.toHaveBeenCalled();
  });
});
