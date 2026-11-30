import { describe, it, expect, afterEach } from 'vitest';
import { activationLine, initLog, log } from '../../core/log';
import { fakeLog } from './helpers/fakeLog';

afterEach(() => initLog(undefined));

describe('log', () => {
  it('writes a line per level', () => {
    const f = fakeLog();
    log.trace('t');
    log.debug('d');
    log.info('i');
    log.warn('w');
    log.error('e');
    expect(f.lines.map((l) => [l.level, l.line])).toEqual([
      ['trace', 't'],
      ['debug', 'd'],
      ['info', 'i'],
      ['warn', 'w'],
      ['error', 'e'],
    ]);
  });

  it('error writes the message and the stack', () => {
    const f = fakeLog();
    const error = new Error('disk full');
    log.error('error write', error, { id: 'T-1' });
    const fields = f.fields(f.lines[0].line);
    expect(fields).toEqual({ id: 'T-1', message: 'disk full', stack: error.stack });
  });

  it('prints the fields as one JSON object after the message', () => {
    const f = fakeLog();
    log.info('load', { host: 'sidebar', changed: 2 });
    expect(f.lines[0].line).toBe('load {"host":"sidebar","changed":2}');
  });

  it('writes nothing before initLog', () => {
    const f = fakeLog();
    f.restore();
    log.info('lost');
    log.error('lost', new Error('x'));
    expect(f.lines).toEqual([]);
  });
});

describe('activationLine', () => {
  it('Activation writes the root', () => {
    const text = activationLine({ root: '/p/backlog', configPath: '/p/backlog/config.yml' }, [
      'To Do',
      'Done',
    ]);
    expect(text).toBe(
      'activate {"root":"/p/backlog","configPath":"/p/backlog/config.yml","statuses":["To Do","Done"]}'
    );
  });

  it('Activation without a board', () => {
    expect(activationLine(undefined, [])).toMatch(/^activate no board/);
  });

  it('Switching the board', () => {
    const first = activationLine({ root: '/a/backlog', configPath: '/a/backlog/config.yml' }, [
      'To Do',
    ]);
    const second = activationLine({ root: '/b/backlog', configPath: '/b/backlog/config.yml' }, [
      'Open',
      'Closed',
    ]);
    expect(first).not.toBe(second);
    expect(second).toContain('"root":"/b/backlog"');
    expect(second).toContain('"configPath":"/b/backlog/config.yml"');
    expect(second).toContain('"statuses":["Open","Closed"]');
  });
});
