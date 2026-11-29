import * as vscode from 'vscode';
import { TasksViewProvider } from './providers/TasksViewProvider';
import { TasksPanelProvider } from './providers/TasksPanelProvider';
import { TaskDetailProvider } from './providers/TaskDetailProvider';
import { ContentDetailProvider } from './providers/ContentDetailProvider';
import { TaskPreviewViewProvider } from './providers/TaskPreviewViewProvider';
import { BacklogParser } from './core/BacklogParser';
import { BacklogWriter } from './core/BacklogWriter';
import { TaskCreatePanel } from './providers/TaskCreatePanel';
import { FileWatcher } from './core/FileWatcher';
import { readTaskHome, taskHomeGlob } from './core/taskHome';
import { BacklogCli } from './core/BacklogCli';
import { wireWatcher, type WatcherTargets } from './core/wireWatcher';
import type { DataSourceMode } from './core/types';
import { createBacklogDocumentSelector } from './language/documentSelector';
import { BacklogCompletionProvider } from './language/BacklogCompletionProvider';
import { BacklogDocumentLinkProvider } from './language/BacklogDocumentLinkProvider';
import { BacklogHoverProvider } from './language/BacklogHoverProvider';
import { registerBoardCommands } from './commands/boardCommands';
import { registerInitBacklogCommand } from './commands/initBacklogCommand';
import { BacklogWorkspaceManager, type BacklogRoot } from './core/BacklogWorkspaceManager';
import { detectPackageManager } from './core/AgentIntegrationDetector';

let fileWatcher: FileWatcher | undefined;
let watcherWiring: vscode.Disposable | undefined;
let crossBranchStatusBarItem: vscode.StatusBarItem | undefined;
let workspaceStatusBarItem: vscode.StatusBarItem | undefined;

/**
 * The cross-cutting surface both Tasks board hosts (sidebar `TasksViewProvider`
 * and editor-tab `TasksPanelProvider`) expose, so activation can fan updates out
 * to all of them at once instead of poking each by name.
 */
interface TasksBoardSurface {
  refresh(): Promise<void>;
  setParser(parser: BacklogParser): void;
  setWorkspaceRoot(root: string): void;
  setDataSourceMode(mode: DataSourceMode, reason?: string): void;
  setActiveEditedTaskId(taskId: string | null): void;
  checkAndSendIntegrationState(): Promise<void>;
}

export function activate(context: vscode.ExtensionContext) {
  console.log('[Backlog.md] Extension activating...');
  console.log('[Backlog.md] Extension URI:', context.extensionUri.toString());
  console.log(
    '[Backlog.md] Workspace folders:',
    vscode.workspace.workspaceFolders?.map((f) => f.uri.fsPath)
  );

  // Initialize workspace manager
  const manager = new BacklogWorkspaceManager(context.workspaceState);
  context.subscriptions.push(manager);
  const activeRoot = manager.initialize();
  manager.startWatching();

  const backlogFolder = activeRoot?.backlogPath;

  if (!backlogFolder) {
    console.log('[Backlog.md] No backlog folder found in workspace');
  } else {
    console.log('[Backlog.md] Found backlog folder:', backlogFolder);
  }

  // Initialize parser (may be undefined if no backlog folder)
  let parser = activeRoot
    ? new BacklogParser(activeRoot.backlogPath, activeRoot.configPath, activeRoot.projectRoot)
    : undefined;

  // Language providers: re-registered on backlog switch (selector varies per backlog dir)
  let completionProvider: BacklogCompletionProvider | undefined;
  let linkProvider: BacklogDocumentLinkProvider | undefined;
  let hoverProvider: BacklogHoverProvider | undefined;
  let languageProviderDisposables: vscode.Disposable[] = [];

  // Ensure language provider registrations are cleaned up on deactivation
  context.subscriptions.push({
    dispose: () => languageProviderDisposables.forEach((d) => d.dispose()),
  });

  async function registerLanguageProviders(activeParser: BacklogParser, backlogDir: string) {
    const taskHome = await activeParser.getConfig().then(readTaskHome, () => undefined);
    // The backlog was switched while the config was read; that switch registers its own.
    if (activeParser !== parser) return;
    for (const d of languageProviderDisposables) d.dispose();
    languageProviderDisposables = [];

    const selector = createBacklogDocumentSelector(backlogDir, taskHome);
    completionProvider = new BacklogCompletionProvider(activeParser);
    linkProvider = new BacklogDocumentLinkProvider(activeParser);
    hoverProvider = new BacklogHoverProvider(activeParser);

    languageProviderDisposables.push(
      vscode.languages.registerCompletionItemProvider(
        selector,
        completionProvider,
        '-' // Trigger on '-' for task ID prefixes like TASK-
      ),
      vscode.languages.registerDocumentLinkProvider(selector, linkProvider),
      vscode.languages.registerHoverProvider(selector, hoverProvider)
    );
    console.log('[Backlog.md] Language providers registered for:', backlogDir);
  }

  if (parser && activeRoot) {
    console.log('[Backlog.md] Parser initialized');
    void registerLanguageProviders(parser, activeRoot.backlogDir);
  }

  // Initialize file watcher (only if backlog folder exists)
  if (backlogFolder) {
    fileWatcher = new FileWatcher(backlogFolder);
    if (parser) watchTaskHome(fileWatcher, parser);
    console.log('[Backlog.md] File watcher initialized');
    context.subscriptions.push(fileWatcher);
  }

  // Register Tasks view provider (unified Kanban + List view)
  const tasksProvider = new TasksViewProvider(context.extensionUri, parser, context);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('backlog.kanban', tasksProvider)
  );
  console.log('[Backlog.md] Tasks view provider registered');

  // Editor-tab host for the same Tasks board (opened on demand, synced via disk)
  const tasksPanelProvider = new TasksPanelProvider(context.extensionUri, parser, context);
  context.subscriptions.push(tasksPanelProvider);

  // Both Tasks board surfaces (sidebar + editor tab) are driven together — fan
  // every cross-cutting update out to all of them so they stay in sync.
  const tasksHosts: TasksBoardSurface[] = [tasksProvider, tasksPanelProvider];
  const refreshBoards = () => tasksHosts.forEach((host) => host.refresh());
  const workspaceRootPath = activeRoot?.projectRoot;
  if (workspaceRootPath) {
    tasksHosts.forEach((host) => host.setWorkspaceRoot(workspaceRootPath));
  }

  const taskPreviewProvider = new TaskPreviewViewProvider(
    context.extensionUri,
    parser,
    context,
    refreshBoards
  );
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider('backlog.taskPreview', taskPreviewProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    })
  );
  tasksProvider.setTaskSelectionHandler((taskRef) => taskPreviewProvider.selectTask(taskRef));
  console.log('[Backlog.md] Task preview view provider registered');

  // Create Task Detail provider for opening task details in editor
  const taskDetailProvider = new TaskDetailProvider(context.extensionUri, parser);
  if (backlogFolder) {
    taskDetailProvider.setBacklogPath(backlogFolder);
  }
  const watcherTargets: WatcherTargets = {
    refreshBoards,
    refreshPreview: () => taskPreviewProvider.refresh(),
    fileChanged: (uri) => TaskDetailProvider.onFileChanged(uri, taskDetailProvider),
  };
  console.log('[Backlog.md] Task detail provider created');

  // Track active edited task for board highlighting and routing
  TaskDetailProvider.onActiveTaskChanged((taskId) => {
    tasksHosts.forEach((host) => host.setActiveEditedTaskId(taskId));
  });

  // Create Content Detail provider for opening docs/decisions in editor
  const contentDetailProvider = new ContentDetailProvider(context.extensionUri, parser);
  console.log('[Backlog.md] Content detail provider created');

  // --- switchActiveBacklog: consolidated reinit logic ---
  function switchActiveBacklog(root: BacklogRoot | undefined) {
    if (!root) return;

    console.log('[Backlog.md] Switching active backlog to:', root.backlogPath);

    // Dispose old file watcher and its pending batch
    watcherWiring?.dispose();
    if (fileWatcher) {
      fileWatcher.dispose();
    }

    // Create new parser and file watcher
    parser = new BacklogParser(root.backlogPath, root.configPath, root.projectRoot);
    fileWatcher = new FileWatcher(root.backlogPath);
    watchTaskHome(fileWatcher, parser);
    context.subscriptions.push(fileWatcher);

    watcherWiring = wireWatcher(fileWatcher, watcherTargets);

    // Update all view providers
    tasksHosts.forEach((host) => host.setWorkspaceRoot(root.projectRoot));
    tasksHosts.forEach((host) => host.setParser(parser!));
    taskPreviewProvider.setParser(parser);
    taskDetailProvider.setParser(parser);
    taskDetailProvider.setBacklogPath(root.backlogPath);
    contentDetailProvider.setParser(parser);

    // Re-register language providers (selector may differ per backlog dir)
    void registerLanguageProviders(parser, root.backlogDir);

    // Refresh views
    refreshBoards();

    // Check cross-branch config for the new root
    checkCrossBranchConfig(parser, context, tasksHosts);

    // Check agent integration status for the new root
    tasksHosts.forEach((host) => host.checkAndSendIntegrationState());

    // Update workspace status bar
    updateWorkspaceStatusBar(manager);
  }

  // Subscribe to active root changes (e.g. from selectBacklog or addRoot)
  context.subscriptions.push(
    manager.onDidChangeActiveRoot((root) => {
      switchActiveBacklog(root);
    })
  );

  // --- Workspace status bar (shown when multiple roots) ---
  function updateWorkspaceStatusBar(mgr: BacklogWorkspaceManager) {
    const roots = mgr.getRoots();
    if (roots.length <= 1) {
      workspaceStatusBarItem?.hide();
      return;
    }
    if (!workspaceStatusBarItem) {
      workspaceStatusBarItem = vscode.window.createStatusBarItem(
        vscode.StatusBarAlignment.Left,
        99
      );
      workspaceStatusBarItem.command = 'backlog.selectBacklog';
      context.subscriptions.push(workspaceStatusBarItem);
    }
    const active = mgr.getActiveRoot();
    workspaceStatusBarItem.text = `$(checklist) ${active?.label ?? 'No backlog'}`;
    workspaceStatusBarItem.tooltip = active
      ? `${active.backlogPath} — Click to switch`
      : 'Click to select a backlog';
    workspaceStatusBarItem.show();
  }
  updateWorkspaceStatusBar(manager);

  registerBoardCommands(context, {
    manager,
    tasksProvider,
    tasksPanelProvider,
    taskDetailProvider,
    contentDetailProvider,
    getParser: () => parser,
    refreshBoards,
  });
  context.subscriptions.push(registerInitBacklogCommand(manager, tasksProvider));

  // Register agent integration setup command
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.setupAgentIntegration', async () => {
      const cliResult = await BacklogCli.isAvailable();

      if (cliResult.available) {
        // CLI available — run backlog init in terminal (re-init shows integration wizard)
        const terminal = vscode.window.createTerminal('Backlog Agent Setup');
        terminal.show();
        terminal.sendText('backlog init');
        return;
      }

      // CLI not available — detect package manager and offer install
      const pm = await detectPackageManager();

      if (pm) {
        const installCmd =
          pm === 'bun'
            ? 'bun install -g backlog.md && backlog init'
            : 'npm install -g backlog.md && backlog init';

        const terminal = vscode.window.createTerminal('Backlog Agent Setup');
        terminal.show();
        terminal.sendText(installCmd);
      } else {
        // No package manager found — offer to open documentation
        const selection = await vscode.window.showInformationMessage(
          'No package manager (bun or npm) found. Install Backlog.md CLI manually to set up agent integration.',
          'Open Documentation'
        );
        if (selection === 'Open Documentation') {
          vscode.env.openExternal(vscode.Uri.parse('https://github.com/MrLesk/Backlog.md'));
        }
      }
    })
  );

  // Register create task command (opens form to create a draft)
  const writer = new BacklogWriter();
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.createTask', () => {
      const activeBacklogPath = manager.getActiveRoot()?.backlogPath;
      if (!activeBacklogPath || !parser) {
        vscode.window.showErrorMessage('No backlog folder found in workspace');
        return;
      }

      TaskCreatePanel.show(context.extensionUri, writer, parser, activeBacklogPath, {
        tasksProvider,
        taskDetailProvider,
      });
    })
  );

  // Register create milestone command
  context.subscriptions.push(
    vscode.commands.registerCommand('backlog.createMilestone', async () => {
      const activeBacklogPath = manager.getActiveRoot()?.backlogPath;
      if (!activeBacklogPath || !parser) {
        vscode.window.showErrorMessage('No backlog folder found in workspace');
        return;
      }

      const title = await vscode.window.showInputBox({
        prompt: 'Enter milestone title',
        placeHolder: 'e.g., v1.0 Launch',
        ignoreFocusOut: true,
      });
      const normalizedTitle = title?.trim();
      if (!normalizedTitle) {
        return;
      }

      try {
        const milestone = await writer.createMilestone(
          activeBacklogPath,
          normalizedTitle,
          undefined,
          parser
        );
        parser.invalidateMilestoneCache();
        vscode.window.showInformationMessage(`Created milestone "${milestone.name}"`);
        tasksProvider.refresh();
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to create milestone: ${error}`);
      }
    })
  );

  // Listen for file changes (only if we have a file watcher)
  if (fileWatcher) watcherWiring = wireWatcher(fileWatcher, watcherTargets);

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('backlog.taskIdDisplay')) {
        refreshBoards();
      }
    })
  );

  // Check for cross-branch feature configuration and CLI availability
  if (parser) {
    checkCrossBranchConfig(parser, context, tasksHosts);
    tasksHosts.forEach((host) => host.checkAndSendIntegrationState());
  }

  console.log('[Backlog.md] Extension activation complete!');
}

export function deactivate() {
  watcherWiring?.dispose();
  if (fileWatcher) {
    fileWatcher.dispose();
  }
  if (crossBranchStatusBarItem) {
    crossBranchStatusBarItem.dispose();
  }
  if (workspaceStatusBarItem) {
    workspaceStatusBarItem.dispose();
  }
}

/**
 * With `task_home`, task files are symlinks into directories outside the
 * backlog folder; watch those real files too. Skipped when the watcher was
 * replaced meanwhile. A change of `task_home` needs a window reload.
 */
function watchTaskHome(watcher: FileWatcher, parser: BacklogParser): void {
  void parser.getConfig().then((config) => {
    const taskHome = readTaskHome(config);
    if (taskHome && fileWatcher === watcher) {
      watcher.addPattern(parser.getProjectRoot(), taskHomeGlob(taskHome));
    }
  });
}

/**
 * Check if cross-branch features are configured.
 * Now uses native git support instead of external CLI.
 * Shows appropriate status bar indicators.
 */
async function checkCrossBranchConfig(
  parser: BacklogParser,
  context: vscode.ExtensionContext,
  tasksHosts: TasksBoardSurface[]
): Promise<void> {
  try {
    const config = await parser.getConfig();
    const crossBranchEnabled = config.check_active_branches === true;

    if (!crossBranchEnabled) {
      // Local-only mode is configured (or default) - hide status bar
      console.log('[Backlog.md] Cross-branch features not enabled in config');
      return;
    }

    // Cross-branch features are enabled - native support is now available
    console.log('[Backlog.md] Cross-branch features enabled, using native git support');

    // Create status bar item
    crossBranchStatusBarItem = BacklogCli.createStatusBarItem();
    context.subscriptions.push(crossBranchStatusBarItem);

    // Update to show cross-branch mode
    BacklogCli.updateStatusBarItem(crossBranchStatusBarItem, 'cross-branch');

    // Notify the tasks boards about the data source mode
    tasksHosts.forEach((host) => host.setDataSourceMode('cross-branch'));
  } catch (error) {
    console.error('[Backlog.md] Error checking cross-branch config:', error);
  }
}
