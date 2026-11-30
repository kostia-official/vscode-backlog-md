import * as vscode from 'vscode';
import { WebviewMessage, DataSourceMode } from '../core/types';
import { BacklogParser } from '../core/BacklogParser';
import { TasksController, TasksHost, TasksViewMode, TaskSelectionRef } from './TasksController';
import { getTasksWebviewHtml } from './tasksWebviewHtml';
import type { LoadReason } from './BoardFeed';
import type { HostDump } from '../core/boardDump';
import type { RereadReason } from '../core/rereadTriggers';
import { log } from '../core/log';

/**
 * Sidebar (activity-bar) host for the unified Tasks board.
 *
 * Thin `WebviewViewProvider` adapter: it owns the `WebviewView` lifecycle and
 * delegates all data loading and message handling to a host-agnostic
 * {@link TasksController}. The same controller also drives the editor-tab host
 * (`TasksPanelProvider`); see {@link TasksHost}.
 */
export class TasksViewProvider implements vscode.WebviewViewProvider {
  readonly kind = 'sidebar';
  private _view?: vscode.WebviewView;
  private readonly controller: TasksController;

  constructor(
    private readonly extensionUri: vscode.Uri,
    parser: BacklogParser | undefined,
    context?: vscode.ExtensionContext
  ) {
    const host: TasksHost = {
      kind: 'sidebar',
      postMessage: (message) => this._view?.webview.postMessage(message),
      // A hidden or disposed sidebar gets nothing; it re-reads when shown again.
      isReady: () => !!this._view?.visible,
    };
    this.controller = new TasksController(host, parser, context);
  }

  setParser(parser: BacklogParser): void {
    this.controller.setParser(parser);
  }

  setTaskSelectionHandler(handler: (taskRef: TaskSelectionRef) => void | Promise<void>): void {
    this.controller.setTaskSelectionHandler(handler);
  }

  setActiveEditedTaskId(taskId: string | null): void {
    this.controller.setActiveEditedTaskId(taskId);
  }

  setWorkspaceRoot(root: string): void {
    this.controller.setWorkspaceRoot(root);
  }

  setDataSourceMode(mode: DataSourceMode, reason?: string): void {
    this.controller.setDataSourceMode(mode, reason);
  }

  getDataSourceMode(): DataSourceMode {
    return this.controller.getDataSourceMode();
  }

  setViewMode(mode: TasksViewMode): void {
    this.controller.setViewMode(mode);
  }

  filterByLabel(label: string): void {
    this.controller.filterByLabel(label);
  }

  checkAndSendIntegrationState(): Promise<void> {
    return this.controller.checkAndSendIntegrationState();
  }

  /** The dump of the sidebar board; none while the sidebar was never opened. */
  dump(): Promise<HostDump | undefined> {
    return this._view ? this.controller.dump() : Promise.resolve(undefined);
  }

  reread(reason: RereadReason): Promise<void> {
    return this.controller.reread(reason);
  }

  refresh(reason?: LoadReason): Promise<void> {
    return this.controller.refresh({ reason });
  }

  resolveWebviewView(
    webviewView: vscode.WebviewView,
    _resolveContext: vscode.WebviewViewResolveContext,
    _token: vscode.CancellationToken
  ): void | Thenable<void> {
    log.info('webview sidebar board resolved');
    this._view = webviewView;

    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: [this.extensionUri],
    };

    webviewView.webview.html = getTasksWebviewHtml(webviewView.webview, this.extensionUri);

    webviewView.webview.onDidReceiveMessage(async (message: WebviewMessage) => {
      await this.controller.handleMessage(message);
    });
    webviewView.onDidDispose(() => {
      if (this._view === webviewView) this._view = undefined;
    });
    // A hidden sidebar's webview is destroyed (no retained context): shown again, it gets it all.
    webviewView.onDidChangeVisibility(() => {
      if (webviewView.visible) void this.controller.reread('visible');
      else this.controller.resetFeed();
    });

    // Load saved view mode / collapse state, then trigger the initial data load
    this.controller.loadPersistedState();
    this.controller.resetFeed();
    this.controller.refresh({ reason: 'webview' });
  }
}
