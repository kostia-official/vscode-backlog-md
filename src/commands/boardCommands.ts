import * as vscode from 'vscode';
import type { BacklogParser } from '../core/BacklogParser';
import type { BacklogWorkspaceManager } from '../core/BacklogWorkspaceManager';
import { realpathOr } from '../core/taskHome';
import type { TaskSource } from '../core/types';
import type { TasksViewProvider } from '../providers/TasksViewProvider';
import type { TasksPanelProvider } from '../providers/TasksPanelProvider';
import { TaskDetailProvider } from '../providers/TaskDetailProvider';
import type { ContentDetailProvider } from '../providers/ContentDetailProvider';

export interface BoardCommandDeps {
  manager: BacklogWorkspaceManager;
  tasksProvider: TasksViewProvider;
  tasksPanelProvider: TasksPanelProvider;
  taskDetailProvider: TaskDetailProvider;
  contentDetailProvider: ContentDetailProvider;
  getParser(): BacklogParser | undefined;
  refreshBoards(): void;
}

/** The board's view-mode, open and navigation commands. */
export function registerBoardCommands(context: vscode.ExtensionContext, deps: BoardCommandDeps) {
  const {
    manager,
    tasksProvider,
    tasksPanelProvider,
    taskDetailProvider,
    contentDetailProvider,
    getParser,
    refreshBoards,
  } = deps;

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openKanban', () => {
      vscode.commands.executeCommand('backlog.kanban.focus');
    })
  );

  // Open the Tasks board as a full editor tab (synced with the sidebar)
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openTasksInEditor', () => {
      tasksPanelProvider.reveal();
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openTaskList', () => {
      vscode.commands.executeCommand('backlog.taskList.focus');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openDashboard', () => {
      tasksProvider.setViewMode('dashboard');
      vscode.commands.executeCommand('backlog.kanban.focus');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.refresh', () => {
      refreshBoards();
    })
  );

  // Register 3-way view mode toggle commands (kanban | list | drafts)
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showListView', () => {
      tasksProvider.setViewMode('list');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'list');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showKanbanView', () => {
      tasksProvider.setViewMode('kanban');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'kanban');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showDraftsView', () => {
      tasksProvider.setViewMode('drafts');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'drafts');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showArchivedView', () => {
      tasksProvider.setViewMode('archived');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'archived');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showDocsView', () => {
      tasksProvider.setViewMode('docs');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'docs');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.showDecisionsView', () => {
      tasksProvider.setViewMode('decisions');
      vscode.commands.executeCommand('setContext', 'backlog.viewMode', 'decisions');
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openDocumentDetail', (docId: string) => {
      contentDetailProvider.openDocument(docId);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openDecisionDetail', (decisionId: string) => {
      contentDetailProvider.openDecision(decisionId);
    })
  );

  // Initialize context for view mode: derive from saved state
  const savedDraftsMode = context.globalState.get<boolean>('backlog.showingDrafts', false);
  const savedViewMode = savedDraftsMode
    ? 'drafts'
    : context.globalState.get<
        'kanban' | 'list' | 'drafts' | 'archived' | 'dashboard' | 'docs' | 'decisions'
      >('backlog.viewMode', 'kanban');
  vscode.commands.executeCommand('setContext', 'backlog.viewMode', savedViewMode);

  // Register filter by label command (used by task detail clickable labels)
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.filterByLabel', async (label: string) => {
      // The board the user sees is the editor tab when open, else the sidebar,
      // which must be focused to have a webview that receives the label.
      if (tasksPanelProvider.isOpen()) return tasksPanelProvider.filterByLabel(label);
      await vscode.commands.executeCommand('backlog.kanban.focus');
      tasksProvider.filterByLabel(label);
    })
  );

  context.subscriptions.push(
    vscode.commands.registerCommand(
      'backlog.openTaskDetail',
      (
        task: string | { taskId: string; filePath?: string; source?: TaskSource; branch?: string },
        options?: { preserveFocus?: boolean; viewColumn?: vscode.ViewColumn }
      ) => {
        taskDetailProvider.openTask(task, options);
      }
    )
  );

  // Register open markdown command
  const openMarkdownCommand = async () => {
    const taskId = TaskDetailProvider.getCurrentTaskId();
    if (!taskId) {
      vscode.window.showInformationMessage('No task is currently open');
      return;
    }
    const parser = getParser();
    if (!parser) {
      vscode.window.showErrorMessage('No backlog folder found');
      return;
    }
    const task = await parser.getTask(taskId);
    if (task?.filePath) {
      vscode.commands.executeCommand('vscode.open', vscode.Uri.file(realpathOr(task.filePath)));
    }
  };

  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openMarkdown', openMarkdownCommand)
  );

  // Backward-compatible alias for older keybindings/macros
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.openRawMarkdown', openMarkdownCommand)
  );

  // Register backlog.selectBacklog command
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.selectBacklog', async () => {
      await manager.selectBacklog();
    })
  );
}
