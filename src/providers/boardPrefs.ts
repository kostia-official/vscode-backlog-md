import * as vscode from 'vscode';
import type { ExtensionMessage, TaskIdDisplayMode, TasksViewSettings } from '../core/types';
import type { TasksViewMode } from './TasksController';

/** The board's saved view preferences: view mode, milestone grouping and collapsed groups. */
export class BoardPrefs {
  milestoneGrouping = false;
  collapsedColumns = new Set<string>();
  collapsedMilestones = new Set<string>();

  constructor(private readonly context?: vscode.ExtensionContext) {}

  /** The saved view mode; the legacy `showingDrafts` flag means drafts. */
  static savedViewMode(context: vscode.ExtensionContext): TasksViewMode {
    const legacyDrafts = context.globalState.get<boolean>('backlog.showingDrafts', false);
    return legacyDrafts
      ? 'drafts'
      : context.globalState.get<TasksViewMode>('backlog.viewMode', 'kanban');
  }

  /** Restores the saved state; returns the saved view mode, or undefined with no context. */
  load(): TasksViewMode | undefined {
    if (!this.context) return undefined;
    const state = this.context.globalState;
    const viewMode = BoardPrefs.savedViewMode(this.context);
    this.milestoneGrouping = state.get('backlog.milestoneGrouping', false);
    this.collapsedColumns = new Set(state.get<string[]>('backlog.collapsedColumns', []));
    this.collapsedMilestones = new Set(state.get<string[]>('backlog.collapsedMilestones', []));
    return viewMode;
  }

  saveViewMode(mode: TasksViewMode): void {
    if (!this.context) return;
    this.context.globalState.update('backlog.viewMode', mode);
    this.context.globalState.update('backlog.showingDrafts', mode === 'drafts');
  }

  async toggleColumn(status: string): Promise<ExtensionMessage> {
    await this.toggle(this.collapsedColumns, status, 'backlog.collapsedColumns');
    return { type: 'columnCollapseChanged', collapsedColumns: Array.from(this.collapsedColumns) };
  }

  async toggleMilestone(milestone: string): Promise<ExtensionMessage> {
    await this.toggle(this.collapsedMilestones, milestone, 'backlog.collapsedMilestones');
    return {
      type: 'milestoneCollapseChanged',
      collapsedMilestones: Array.from(this.collapsedMilestones),
    };
  }

  async setMilestoneGrouping(enabled: boolean): Promise<ExtensionMessage> {
    this.milestoneGrouping = enabled;
    await this.context?.globalState.update('backlog.milestoneGrouping', enabled);
    return { type: 'milestoneGroupingChanged', enabled };
  }

  private async toggle(set: Set<string>, key: string, stateKey: string): Promise<void> {
    if (set.has(key)) set.delete(key);
    else set.add(key);
    await this.context?.globalState.update(stateKey, Array.from(set));
  }
}

/** The board display settings from the `backlog` VS Code configuration. */
export function tasksViewSettings(): TasksViewSettings {
  const configuredMode = vscode.workspace
    .getConfiguration('backlog')
    .get<TaskIdDisplayMode>('taskIdDisplay', 'full');
  const taskIdDisplay: TaskIdDisplayMode =
    configuredMode === 'number' || configuredMode === 'hidden' ? configuredMode : 'full';
  return { taskIdDisplay };
}
