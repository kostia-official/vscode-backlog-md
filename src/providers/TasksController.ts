import * as vscode from 'vscode';
import { WebviewMessage, ExtensionMessage, DataSourceMode, TaskSource } from '../core/types';
import { BacklogParser } from '../core/BacklogParser';
import { BacklogWriter } from '../core/BacklogWriter';
import { perfLog } from '../core/perfLog';
import { log } from '../core/log';
import type { HostDump } from '../core/boardDump';
import { BOARD_MODES, BoardFeed, type BoardMode, type LoadReason } from './BoardFeed';
import type { RereadReason } from '../core/rereadTriggers';
import { reorderTasks, updateTask, updateTaskStatus, type BoardWriteHost } from './boardWrites';
import { runLifecycle } from './boardLifecycle';
import { BoardPrefs, tasksViewSettings } from './boardPrefs';
import { DashboardFeed } from './dashboardStats';
import { postLoadError } from './loadError';
import { dismissIntegrationBanner, integrationBannerState } from './integrationBanner';
import { openTaskFromBoard, selectTaskFromBoard } from './boardNavigation';

export type TasksViewMode =
  | 'kanban'
  | 'list'
  | 'drafts'
  | 'archived'
  | 'dashboard'
  | 'docs'
  | 'decisions';

export interface TaskSelectionRef {
  taskId: string;
  filePath?: string;
  source?: TaskSource;
  branch?: string;
}

/**
 * The surface that hosts a Tasks board webview.
 *
 * `TasksController` holds all board state and logic but never touches a
 * `WebviewView` or `WebviewPanel` directly — it communicates only through this
 * interface, so the same controller can drive the sidebar view
 * (`TasksViewProvider`, kind `'sidebar'`) or an editor tab
 * (`TasksPanelProvider`, kind `'editor'`).
 */
export interface TasksHost {
  /** Discriminator so the controller can vary select/open policy per host. */
  readonly kind: 'sidebar' | 'editor';
  /** Post a message to the webview. Safe to call when the host is not ready (no-op). */
  postMessage(message: ExtensionMessage): Thenable<boolean> | void;
  /** Whether the webview currently exists and can receive messages / be refreshed. */
  isReady(): boolean;
}

/**
 * Host-agnostic controller for the unified Tasks board (Kanban + List + the
 * dashboard/docs/decisions/drafts/archived tabs).
 *
 * Responsible for loading tasks/statuses/milestones, handling webview messages
 * (status changes, reordering, archive/complete/promote, view-mode switching,
 * collapse state, integration banner, etc.), and persisting view preferences.
 * Rendering host setup (HTML, message wiring, lifecycle) lives in the adapters.
 */
export class TasksController {
  private viewMode: TasksViewMode = 'kanban';
  private dataSourceMode: DataSourceMode = 'local-only';
  private dataSourceReason?: string;
  private activeEditedTaskId: string | null = null;
  // Re-posted on each refresh until the webview acknowledges it, so a webview that was
  // hidden or not yet loaded still gets the label from a chip clicked elsewhere.
  private pendingLabel: string | null = null;
  private readonly writer = new BacklogWriter();
  private workspaceRoot: string | undefined;
  private onSelectTask?: (taskRef: TaskSelectionRef) => void | Promise<void>;
  private readonly post = (message: ExtensionMessage) => this.host.postMessage(message);
  private readonly dumpReplies = new Set<(webview: HostDump['webview']) => void>();
  private readonly feed = new BoardFeed({
    host: () => this.host.kind,
    parser: () => this.parser,
    ready: () => this.host.isReady(),
    mode: () => this.viewMode,
    crossBranch: () => this.dataSourceMode === 'cross-branch',
    post: (message) => this.host.postMessage(message),
    before: (side) => this.postBoardState(side),
    after: () => {
      if (this.pendingLabel)
        this.host.postMessage({ type: 'setLabelFilter', label: this.pendingLabel });
    },
  });

  private readonly prefs: BoardPrefs;
  private readonly dashboard = new DashboardFeed({
    ready: () => this.host.isReady(),
    parser: () => this.parser,
    shown: () => this.viewMode === 'dashboard',
    post: (message) => this.host.postMessage(message),
  });

  constructor(
    private readonly host: TasksHost,
    private parser: BacklogParser | undefined,
    private readonly context?: vscode.ExtensionContext
  ) {
    this.prefs = new BoardPrefs(context);
  }

  setParser(parser: BacklogParser): void {
    this.parser = parser;
  }

  setTaskSelectionHandler(handler: (taskRef: TaskSelectionRef) => void | Promise<void>): void {
    this.onSelectTask = handler;
  }

  /** Update the active edited task ID and notify the webview for highlighting */
  setActiveEditedTaskId(taskId: string | null): void {
    this.activeEditedTaskId = taskId;
    this.host.postMessage({ type: 'activeEditedTaskChanged', taskId });
  }

  /** Set the workspace root path for integration detection */
  setWorkspaceRoot(root: string): void {
    this.workspaceRoot = root;
  }

  /**
   * Load saved view mode, milestone grouping, and collapsed columns from globalState.
   * Called by the host when its webview is (re)created.
   */
  loadPersistedState(): void {
    this.viewMode = this.prefs.load() ?? this.viewMode;
  }

  /**
   * Check agent integration status and send banner state to webview.
   * Respects dismissal persisted in globalState.
   */
  async checkAndSendIntegrationState(): Promise<void> {
    if (!this.host.isReady() || !this.workspaceRoot) return;
    this.host.postMessage(await integrationBannerState(this.workspaceRoot, this.context));
  }

  /** A new webview: the next board load posts everything. */
  resetFeed(): void {
    this.feed.reset();
  }

  /**
   * Refresh the board: `full` posts the whole board (the webview asked), else only what changed.
   * `reason` names the cause in the load line. Uses cross-branch loading when configured.
   */
  async refresh(opts: { full?: boolean; reason?: LoadReason } = {}): Promise<void> {
    if (!this.host.isReady()) return;

    if (!this.parser) {
      this.host.postMessage({ type: 'noBacklogFolder' });
      return;
    }

    // A label from outside the board shows on kanban or list; the tab may have changed since.
    if (this.pendingLabel && this.viewMode !== 'kanban' && this.viewMode !== 'list') {
      return this.setViewMode('list');
    }

    try {
      if (this.viewMode === 'dashboard') return await this.refreshDashboard();
      if (this.viewMode === 'docs') return await this.refreshDocuments();
      if (this.viewMode === 'decisions') return await this.refreshDecisions();
    } catch (error) {
      postLoadError(this.post, this.viewMode, error, { host: this.host.kind });
      return;
    }
    await this.feed.load(opts);
  }

  /** A re-read with no file event: board modes only, so dashboard, docs and decisions read nothing. */
  reread(reason: RereadReason): Promise<void> {
    if (!this.host.isReady() || !this.parser || !BOARD_MODES.includes(this.viewMode))
      return Promise.resolve();
    return this.feed.load({ reason });
  }

  /** Config, settings and view state, sent before each board load (only changes on a patch load). */
  private async postBoardState(side: (message: ExtensionMessage) => void): Promise<void> {
    const config = await this.parser!.getConfig();
    side({
      type: 'configUpdated',
      config: { projectName: config.project_name, labels: config.labels ?? [] },
    });
    side({ type: 'settingsUpdated', settings: tasksViewSettings() });
    if (config.check_active_branches) this.dataSourceMode = 'cross-branch';
    const mode = this.viewMode as BoardMode;
    side({ type: 'activeTabChanged', tab: mode });
    side({ type: 'draftsModeChanged', enabled: mode === 'drafts' });
    side({
      type: 'viewModeChanged',
      viewMode: mode === 'drafts' || mode === 'archived' ? 'list' : mode,
    });
    side({
      type: 'columnCollapseChanged',
      collapsedColumns: Array.from(this.prefs.collapsedColumns),
    });
    side({
      type: 'milestoneCollapseChanged',
      collapsedMilestones: Array.from(this.prefs.collapsedMilestones),
    });
    side({ type: 'milestoneGroupingChanged', enabled: this.prefs.milestoneGrouping });
  }

  async handleMessage(message: WebviewMessage): Promise<void> {
    switch (message.type) {
      case 'refresh':
        await this.refresh({ full: true, reason: 'webview' });
        break;

      case 'perfRender':
        perfLog('render', { ms: message.ms, cards: message.cards });
        log.info('render', { host: this.host.kind, ms: message.ms, cards: message.cards });
        break;

      case 'boardDump':
        for (const reply of this.dumpReplies)
          reply({ columns: message.columns, cards: message.cards });
        break;

      case 'webviewError': {
        const { message: text, stack, source, messageType } = message;
        log.error('webview-error', undefined, {
          host: this.host.kind,
          source,
          messageType,
          message: text,
          stack,
        });
        break;
      }

      case 'openTask':
        openTaskFromBoard(this.host.kind, message);
        break;

      case 'selectTask':
        await selectTaskFromBoard(this.host.kind, message, this.onSelectTask);
        break;

      case 'focusTaskPreview':
        await vscode.commands.executeCommand('backlog.taskPreview.focus');
        break;

      case 'updateTaskStatus': {
        if (!this.parser) break;
        const { taskId, status, ordinal, additionalOrdinalUpdates } = message;
        await updateTaskStatus(this.writeHost(), taskId, status, ordinal, additionalOrdinalUpdates);
        break;
      }

      case 'updateTask': {
        if (!this.parser) break;
        await updateTask(this.writeHost(), message.taskId, message.updates);
        break;
      }

      case 'reorderTask': {
        if (!this.parser) break;
        await reorderTasks(this.writeHost(), [
          { taskId: message.taskId, ordinal: message.ordinal },
        ]);
        break;
      }

      case 'reorderTasks': {
        if (!this.parser) break;
        await reorderTasks(this.writeHost(), message.updates);
        break;
      }

      case 'archiveTask':
      case 'completeTask':
      case 'promoteDraft':
      case 'restoreTask':
      case 'deleteTask': {
        if (!this.parser || !message.taskId) break;
        await runLifecycle(
          {
            parser: this.parser,
            writer: this.writer,
            refresh: () => this.refresh({ reason: 'write' }),
          },
          message.type,
          message.taskId
        );
        break;
      }

      case 'requestCompletedTasks': {
        if (!this.parser) break;
        try {
          const completedTasks = await this.parser.getCompletedTasks();
          this.host.postMessage({ type: 'completedTasksUpdated', tasks: completedTasks });
        } catch (error) {
          log.error('error load completed tasks', error, { host: this.host.kind });
          this.host.postMessage({ type: 'error', message: 'Failed to load completed tasks' });
        }
        break;
      }

      case 'setViewMode':
        this.setViewMode(message.mode);
        break;

      case 'openDocument':
        vscode.commands.executeCommand('backlog.openDocumentDetail', message.documentId);
        break;

      case 'openDecision':
        vscode.commands.executeCommand('backlog.openDecisionDetail', message.decisionId);
        break;

      case 'createDecision': {
        if (!this.parser) break;
        const title = (await vscode.window.showInputBox({ prompt: 'Decision title' }))?.trim();
        if (!title) break;
        try {
          const { id } = await this.writer.createDecision(this.parser.getBacklogPath(), title);
          await this.refreshDecisions();
          vscode.commands.executeCommand('backlog.openDecisionDetail', id);
        } catch (error) {
          vscode.window.showErrorMessage(`Failed to create decision: ${error}`);
        }
        break;
      }

      case 'filterByStatus': {
        this.setViewMode('list');
        this.setFilter(message.status ? `status:${message.status}` : 'all');
        break;
      }

      case 'labelFilterApplied':
        if (this.pendingLabel === message.label) this.pendingLabel = null;
        break;

      case 'requestCreateTask':
        vscode.commands.executeCommand('backlog.createTask');
        break;

      case 'requestCreateMilestone':
        vscode.commands.executeCommand('backlog.createMilestone');
        break;

      case 'toggleColumnCollapse':
        this.host.postMessage(await this.prefs.toggleColumn(message.status));
        break;

      case 'toggleMilestoneGrouping':
        this.host.postMessage(await this.prefs.setMilestoneGrouping(message.enabled));
        break;

      case 'initBacklog':
        if (message.mode === 'defaults')
          vscode.commands.executeCommand('backlog.init', { defaults: true });
        else vscode.commands.executeCommand('backlog.init');
        break;

      case 'setupAgentIntegration':
        vscode.commands.executeCommand('backlog.setupAgentIntegration');
        break;

      case 'dismissIntegrationBanner':
        this.host.postMessage(await dismissIntegrationBanner(this.workspaceRoot, this.context));
        break;

      case 'toggleMilestoneCollapse':
        this.host.postMessage(await this.prefs.toggleMilestone(message.milestone));
        break;
    }
  }

  private writeHost(): BoardWriteHost {
    return {
      parser: this.parser!,
      writer: this.writer,
      post: (message) => this.host.postMessage(message),
      noteWrite: () => void this.feed.noteWrite(),
      showError: (text) => void vscode.window.showErrorMessage(text),
    };
  }

  /** Set the data source mode and notify the webview */
  setDataSourceMode(mode: DataSourceMode, reason?: string): void {
    this.dataSourceMode = mode;
    this.dataSourceReason = reason;
    this.host.postMessage({ type: 'dataSourceChanged', mode, reason });
  }

  /** Get the current data source mode */
  getDataSourceMode(): DataSourceMode {
    return this.dataSourceMode;
  }

  /**
   * Set the view mode (kanban, list, or drafts) from external command.
   * Drafts mode is treated as a special list view showing draft tasks.
   */
  setViewMode(mode: TasksViewMode): void {
    if (this.viewMode === mode) return;
    this.viewMode = mode;

    const isDrafts = mode === 'drafts';
    const isTaskMode = mode !== 'dashboard' && mode !== 'docs' && mode !== 'decisions';
    this.prefs.saveViewMode(mode);

    // Send unified tab message, and the legacy messages for backward compatibility
    this.host.postMessage({ type: 'activeTabChanged', tab: mode });
    this.host.postMessage({ type: 'draftsModeChanged', enabled: isDrafts });
    if (isTaskMode) {
      this.host.postMessage({
        type: 'viewModeChanged',
        viewMode: isDrafts || mode === 'archived' ? 'list' : mode,
      });
    }

    if (mode === 'dashboard') void this.refreshDashboard();
    else if (mode === 'docs') void this.refreshDocuments();
    else if (mode === 'decisions') void this.refreshDecisions();
    // Every task mode loads: the payload differs (kanban cards carry no description)
    else void this.refresh({ reason: 'mode' });
  }

  /** Set the filter in the list view from external command */
  setFilter(filter: string): void {
    this.host.postMessage({ type: 'setFilter', filter });
  }

  /** Add a label to the board's label filter; tabs other than kanban and list switch to list */
  filterByLabel(label: string): void {
    if (this.viewMode !== 'kanban' && this.viewMode !== 'list') this.setViewMode('list');
    this.pendingLabel = label;
    this.host.postMessage({ type: 'setLabelFilter', label });
  }

  /** Refresh documents list and send to webview */
  async refreshDocuments(): Promise<void> {
    if (!this.host.isReady() || !this.parser) return;

    try {
      const documents = await this.parser.getDocuments();
      this.host.postMessage({ type: 'activeTabChanged', tab: 'docs' });
      this.host.postMessage({ type: 'documentsUpdated', documents });
    } catch (error) {
      postLoadError(this.post, 'documents', error, { host: this.host.kind });
    }
  }

  /** Refresh decisions list and send to webview */
  async refreshDecisions(): Promise<void> {
    if (!this.host.isReady() || !this.parser) return;

    try {
      const decisions = await this.parser.getDecisions();
      this.host.postMessage({ type: 'activeTabChanged', tab: 'decisions' });
      this.host.postMessage({ type: 'decisionsUpdated', decisions });
    } catch (error) {
      postLoadError(this.post, 'decisions', error, { host: this.host.kind });
    }
  }

  /** What this host's feed last posted, and what its webview holds; no reply within 2 s is none. */
  async dump(timeoutMs = 2000): Promise<HostDump> {
    const dump: HostDump = {
      kind: this.host.kind,
      mode: this.viewMode,
      crossBranch: this.dataSourceMode === 'cross-branch',
      lastLoad: this.feed.lastLoadAt,
      extension: this.feed.snapshot(),
    };
    if (!this.host.isReady()) return dump;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done: ((webview: HostDump['webview']) => void) | undefined;
    dump.webview = await new Promise<HostDump['webview']>((resolve) => {
      this.dumpReplies.add(resolve);
      done = resolve;
      timer = setTimeout(() => resolve(undefined), timeoutMs);
      this.host.postMessage({ type: 'requestBoardDump' });
    });
    clearTimeout(timer);
    this.dumpReplies.delete(done!);
    return dump;
  }

  /** Refresh dashboard statistics and send to webview */
  refreshDashboard(): Promise<void> {
    return this.dashboard.refresh();
  }
}
