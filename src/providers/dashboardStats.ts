import type { BacklogParser } from '../core/BacklogParser';
import type { ExtensionMessage, Task } from '../core/types';
import { lastSevenDays } from '../core/recentActivity';
import { log } from '../core/log';

export interface DashboardDeps {
  ready(): boolean;
  parser(): BacklogParser | undefined;
  /** Whether the dashboard is the view mode now. */
  shown(): boolean;
  post(message: ExtensionMessage): void;
}

/** Posts the dashboard statistics, and posts them again at local midnight while the dashboard stays open. */
export class DashboardFeed {
  private midnightTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly deps: DashboardDeps) {}

  async refresh(): Promise<void> {
    const parser = this.deps.parser();
    if (!this.deps.ready() || !parser) return;

    try {
      this.deps.post({ type: 'statsUpdated', stats: await loadDashboardStats(parser) });
      this.scheduleMidnightRefresh();
    } catch (error) {
      log.error('error load dashboard', error);
      this.deps.post({ type: 'error', message: 'Failed to load statistics' });
    }
  }

  /** Moves the last-7-days window at local midnight. */
  private scheduleMidnightRefresh(): void {
    clearTimeout(this.midnightTimer);
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    this.midnightTimer = setTimeout(() => {
      if (this.deps.shown()) void this.refresh();
    }, midnight.getTime() - now.getTime());
  }
}

/** The dashboard statistics of the board: counts by status, priority and milestone, and the last 7 days. */
async function loadDashboardStats(parser: BacklogParser) {
  const [tasks, completedTasks, statuses] = await Promise.all([
    parser.getTasks(),
    parser.getCompletedTasks(),
    parser.getStatuses(),
  ]);
  return {
    ...computeStatistics(tasks, completedTasks.length, statuses),
    last7Days: lastSevenDays([...tasks, ...completedTasks], statuses.at(-1) ?? 'Done'),
  };
}

/**
 * Compute statistics from tasks.
 * The statuses array comes from the backlog config. The last status in the list
 * is treated as the "done" status for milestone completion tracking.
 */
function computeStatistics(
  tasks: Task[],
  completedCount: number = 0,
  statuses: string[] = ['To Do', 'In Progress', 'Done']
): {
  totalTasks: number;
  completedCount: number;
  byStatus: Record<string, number>;
  byPriority: Record<string, number>;
  milestones: Array<{ name: string; total: number; done: number }>;
} {
  // Build byStatus dynamically: start with all config statuses (preserving order)
  const byStatus: Record<string, number> = {};
  for (const status of statuses) {
    byStatus[status] = 0;
  }

  const byPriority: Record<string, number> = {
    high: 0,
    medium: 0,
    low: 0,
    none: 0,
  };

  // The last configured status is treated as the "done" status
  const doneStatus = statuses.length > 0 ? statuses[statuses.length - 1] : 'Done';

  const milestoneMap = new Map<string, { total: number; done: number }>();

  for (const task of tasks) {
    byStatus[task.status] = (byStatus[task.status] || 0) + 1;

    const priority = task.priority || 'none';
    byPriority[priority] = (byPriority[priority] || 0) + 1;

    if (task.milestone) {
      if (!milestoneMap.has(task.milestone)) {
        milestoneMap.set(task.milestone, { total: 0, done: 0 });
      }
      const m = milestoneMap.get(task.milestone)!;
      m.total++;
      if (task.status === doneStatus) {
        m.done++;
      }
    }
  }

  const milestones = Array.from(milestoneMap.entries())
    .map(([name, data]) => ({ name, ...data }))
    .sort((a, b) => {
      const aPct = a.total > 0 ? a.done / a.total : 0;
      const bPct = b.total > 0 ? b.done / b.total : 0;
      return aPct - bPct;
    });

  return {
    totalTasks: tasks.length,
    completedCount,
    byStatus,
    byPriority,
    milestones,
  };
}
