import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import { Task, Milestone, BacklogConfig, BacklogDocument, BacklogDecision } from './types';
import { GitBranchService } from './GitBranchService';
import { CrossBranchTaskLoader } from './CrossBranchTaskLoader';
import { TaskIndex } from './taskIndex';
import { log } from './log';
import { parseTaskContent } from './taskContentParser';
import {
  MilestoneReader,
  normalizeConfigMilestones,
  resolveMilestoneValue,
} from './milestoneReader';
import * as docs from './docParser';

/**
 * Compute subtask relationships from parentTaskId fields.
 * Populates the `subtasks` array on parent tasks by scanning all tasks
 * for those with a matching `parentTaskId`.
 * This overwrites any existing `subtasks` arrays.
 */
export function computeSubtasks(tasks: Task[]): void {
  const parentToChildren = new Map<string, string[]>();
  const taskById = new Map<string, Task>();

  for (const task of tasks) {
    taskById.set(task.id, task);
    if (task.parentTaskId) {
      const children = parentToChildren.get(task.parentTaskId);
      if (children) {
        children.push(task.id);
      } else {
        parentToChildren.set(task.parentTaskId, [task.id]);
      }
    }
  }

  for (const task of tasks) {
    const children = parentToChildren.get(task.id);
    if (children) {
      task.subtasks = children.sort();
      task.subtaskSummaries = children.sort().map((childId) => {
        const child = taskById.get(childId);
        return {
          id: childId,
          title: child?.title ?? childId,
          status: child?.status ?? '',
        };
      });
    }
  }
}

/**
 * Parses Backlog.md task files from the filesystem
 */
export class BacklogParser {
  private cachedConfig: BacklogConfig | undefined;
  private cachedConfigMtime: number | undefined;
  private configReportedMtime: number | undefined;
  private configListener?: (config: BacklogConfig) => void;
  private cachedConfigFilePath: string | undefined;
  private index = new TaskIndex();

  private readonly milestones: MilestoneReader;

  constructor(
    private backlogPath: string,
    private resolvedConfigPath?: string,
    private workspaceRoot?: string
  ) {
    this.milestones = new MilestoneReader(backlogPath);
  }

  /**
   * Get the backlog directory path.
   */
  getBacklogPath(): string {
    return this.backlogPath;
  }

  /**
   * The project root the backlog CLI runs in: the workspace root, else the
   * directory holding the config file, else the backlog directory's parent.
   */
  getProjectRoot(): string {
    if (this.workspaceRoot) return this.workspaceRoot;
    if (this.resolvedConfigPath) return path.dirname(this.resolvedConfigPath);
    return path.dirname(this.backlogPath);
  }

  /**
   * Invalidate the config cache, forcing the next getConfig() call to re-read from disk.
   */
  invalidateConfigCache(): void {
    this.cachedConfig = undefined;
    this.cachedConfigMtime = undefined;
    this.cachedConfigFilePath = undefined;
  }

  /**
   * Invalidate the task cache, forcing subsequent reads to re-parse from disk.
   * @param filePath - If provided, only invalidate the cache for that specific file.
   *                   Otherwise, clear the entire task cache.
   */
  invalidateTaskCache(filePath?: string): void {
    if (filePath) {
      this.index.parsed.delete(filePath);
    } else {
      this.index.clear();
      this.invalidateMilestoneCache();
    }
  }

  /**
   * Invalidate the milestone cache, forcing the next getMilestonesFromFiles() call to re-read from disk.
   */
  invalidateMilestoneCache(): void {
    this.milestones.invalidate();
  }

  /**
   * Get all tasks from the backlog folder
   */
  async getTasks(): Promise<Task[]> {
    return this.getTasksFromFolder('tasks');
  }

  /** The tasks the cache holds for `folderName`, with no stat and no parse: what a load starts from. */
  cachedTasks(folderName = 'tasks'): Task[] {
    const prefix = path.join(this.backlogPath, folderName) + path.sep;
    return [...this.index.parsed]
      .filter(([p]) => p.startsWith(prefix) && !p.slice(prefix.length).includes(path.sep))
      .map(([, entry]) => entry.task);
  }

  /**
   * Get tasks from a specific subfolder within the backlog directory
   */
  async getTasksFromFolder(folderName: string): Promise<Task[]> {
    const folderPath = path.join(this.backlogPath, folderName);

    const scanMtime = this.index.mtime(folderPath);
    if (!fs.existsSync(folderPath)) {
      log.debug('scan folder missing', { path: folderPath });
      this.index.record(folderPath, scanMtime, []);
      return [];
    }

    const files = fs.readdirSync(folderPath).filter((f) => f.endsWith('.md'));
    const tasks: Task[] = [];
    const currentPaths = new Set<string>();
    const milestones = this.milestones.fromFiles();

    for (const file of files) {
      const filePath = path.join(folderPath, file);
      currentPaths.add(filePath);
      try {
        const task = await this.loadTaskFile(filePath, folderName, milestones);
        if (task) tasks.push(task);
      } catch (error) {
        log.error('error task file', error, { path: filePath });
      }
    }

    // Evict cache entries for files that no longer exist in this folder
    const folderPrefix = folderPath + path.sep;
    for (const cachedPath of this.index.parsed.keys()) {
      if (cachedPath.startsWith(folderPrefix) && !currentPaths.has(cachedPath)) {
        this.index.parsed.delete(cachedPath);
      }
    }

    // Deduplicate by task ID (keep last occurrence — matches upstream ContentStore behavior)
    const seenIds = new Map<string, number>();
    for (let i = 0; i < tasks.length; i++) {
      const prevIdx = seenIds.get(tasks[i].id);
      if (prevIdx !== undefined) {
        log.warn('scan duplicate task id, keeping the latest file', {
          id: tasks[i].id,
          folder: folderName,
        });
      }
      seenIds.set(tasks[i].id, i);
    }
    const dedupedTasks =
      seenIds.size === tasks.length ? tasks : [...seenIds.values()].map((idx) => tasks[idx]);

    this.index.record(folderPath, scanMtime, dedupedTasks);
    log.debug('scan folder', { path: folderPath, files: files.length, tasks: dedupedTasks.length });
    return dedupedTasks;
  }

  private loadTaskFile(filePath: string, folder: string, ms = this.milestones.fromFiles()) {
    return this.index.load(filePath, folder, this, (m) => this.resolveMilestoneValue(m, ms));
  }

  /**
   * Get draft tasks from the drafts/ folder.
   * Enforces status: 'Draft' on all returned tasks.
   */
  async getDrafts(): Promise<Task[]> {
    const tasks = await this.getTasksFromFolder('drafts');
    return tasks.map((t) => ({ ...t, status: 'Draft' }));
  }

  /**
   * Get completed tasks from the completed/ folder.
   * Sets source: 'completed' on all returned tasks.
   */
  async getCompletedTasks(): Promise<Task[]> {
    const tasks = await this.getTasksFromFolder('completed');
    return tasks.map((t) => ({ ...t, source: 'completed' as const }));
  }

  /**
   * Get archived tasks from the archive/tasks/ folder.
   * Sets folder: 'archive' on all returned tasks.
   */
  async getArchivedTasks(): Promise<Task[]> {
    return this.getTasksFromFolder('archive/tasks');
  }

  /**
   * Get a single task by ID, searching tasks/, then drafts/, then completed/, then archive/tasks/
   */
  async getTask(taskId: string): Promise<Task | undefined> {
    const folders = ['tasks', 'drafts', 'completed', 'archive/tasks'];
    const hit = this.index.lookup(
      folders.map((f) => path.join(this.backlogPath, f)),
      taskId
    );
    const indexed =
      hit && (await this.loadTaskFile(hit.filePath, folders[hit.at]).catch(() => undefined));
    if (indexed?.id === taskId) return indexed;
    for (const folder of folders) {
      const tasks = await this.getTasksFromFolder(folder);
      const found = tasks.find((t) => t.id === taskId);
      if (found) return found;
    }
    return undefined;
  }

  /**
   * Convert a camelCase string to snake_case
   */
  private camelToSnake(str: string): string {
    return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
  }

  /**
   * Normalize config object keys from camelCase to snake_case.
   * Backlog.md supports both formats in config files.
   */
  private normalizeConfigKeys(raw: Record<string, unknown>): BacklogConfig {
    const normalized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw)) {
      const snakeKey = this.camelToSnake(key);
      // Only use the snake_case version if not already set
      if (!(snakeKey in normalized)) {
        normalized[snakeKey] = value;
      }
      // Also keep the original key if it's already snake_case
      if (key === snakeKey && !(key in normalized)) {
        normalized[key] = value;
      }
    }
    // Normalize zero_padded_ids: boolean→number for backward compat
    if ('zero_padded_ids' in normalized) {
      const val = normalized.zero_padded_ids;
      if (val === true) {
        normalized.zero_padded_ids = 3;
      } else if (val === false || val === 0) {
        delete normalized.zero_padded_ids;
      }
    }

    return normalized as BacklogConfig;
  }

  /**
   * Get the backlog configuration from config.yml
   */
  private resolveConfigFilePath(): string | undefined {
    if (this.resolvedConfigPath && fs.existsSync(this.resolvedConfigPath)) {
      return this.resolvedConfigPath;
    }
    const ymlPath = path.join(this.backlogPath, 'config.yml');
    if (fs.existsSync(ymlPath)) return ymlPath;
    const yamlPath = path.join(this.backlogPath, 'config.yaml');
    if (fs.existsSync(yamlPath)) return yamlPath;
    return undefined;
  }

  async getConfig(): Promise<BacklogConfig> {
    // Resolve config path once, then reuse (invalidateConfigCache resets it)
    if (this.cachedConfigFilePath === undefined) {
      this.cachedConfigFilePath = this.resolveConfigFilePath() ?? '';
    }
    const configPath = this.cachedConfigFilePath;

    if (!configPath) {
      return {};
    }

    let mtime = -1;
    try {
      // Check mtime for cache invalidation
      mtime = fs.statSync(configPath).mtimeMs;
      if (this.cachedConfig && this.cachedConfigMtime === mtime) {
        return this.cachedConfig;
      }

      const content = fs.readFileSync(configPath, 'utf-8');
      const raw = yaml.load(content) as Record<string, unknown> | null;
      if (!raw) {
        this.reportConfig(mtime, () => log.warn('config empty', { path: configPath }));
        return {};
      }
      const config = this.normalizeConfigKeys(raw);
      this.cachedConfig = config;
      this.cachedConfigMtime = mtime;
      this.configListener?.(config);
      return config;
    } catch (error) {
      this.reportConfig(mtime, () => log.error('error config', error, { path: configPath }));
      return {};
    }
  }

  /** Called with each config read from disk (not with a cached one); one listener. */
  onConfigRead(listener: (config: BacklogConfig) => void): void {
    this.configListener = listener;
  }

  /** An empty or broken config is logged once per file version, not on every read. */
  private reportConfig(mtime: number, write: () => void): void {
    if (this.configReportedMtime === mtime) return;
    this.configReportedMtime = mtime;
    write();
  }

  /**
   * Get all milestones, using milestone files as source-of-truth with config fallback.
   */
  async getMilestones(): Promise<Milestone[]> {
    const fileMilestones = this.milestones.fromFiles();
    if (fileMilestones.length > 0) {
      return fileMilestones;
    }

    const config = await this.getConfig();
    return normalizeConfigMilestones(config.milestones);
  }

  /**
   * Get configured statuses (for Kanban columns)
   */
  async getStatuses(): Promise<string[]> {
    const config = await this.getConfig();
    return config.statuses || ['To Do', 'In Progress', 'Done'];
  }

  /**
   * Get all unique labels from config and all tasks (for autocomplete)
   */
  async getUniqueLabels(): Promise<string[]> {
    const tasks = await this.getTasks();
    const config = await this.getConfig();
    const labelSet = new Set<string>(config.labels || []);
    tasks.forEach((task) => task.labels.forEach((l) => labelSet.add(l)));
    return Array.from(labelSet).sort();
  }

  /**
   * Get all unique assignees from all tasks (for autocomplete)
   */
  async getUniqueAssignees(): Promise<string[]> {
    const tasks = await this.getTasks();
    const assigneeSet = new Set<string>();
    tasks.forEach((task) => task.assignee.forEach((a) => assigneeSet.add(a)));
    return Array.from(assigneeSet).sort();
  }

  /**
   * Get task IDs that are blocked by (depend on) the given task.
   * Returns IDs of tasks whose dependencies array contains the given taskId.
   */
  async getBlockedByThisTask(taskId: string): Promise<string[]> {
    const tasks = await this.getTasks();
    return tasks.filter((task) => task.dependencies.includes(taskId)).map((task) => task.id);
  }

  /**
   * Get tasks with cross-branch support.
   * If cross-branch is enabled in config and the workspace is a git repo,
   * loads and merges tasks from all active branches.
   * Falls back to local-only on any errors.
   */
  async getTasksWithCrossBranch(): Promise<Task[]> {
    const config = await this.getConfig();

    // Check if cross-branch features are enabled
    if (!config.check_active_branches) {
      // Local-only mode (default)
      return this.getTasks();
    }

    // Get workspace root (explicit if provided, otherwise parent of backlog folder)
    const wsRoot = this.workspaceRoot ?? path.dirname(this.backlogPath);

    // Check if this is a git repository
    const gitService = new GitBranchService(wsRoot);
    if (!(await gitService.isGitRepository())) {
      log.info('cross-branch off: not a git repository', { root: wsRoot });
      return this.getTasks();
    }

    try {
      const backlogDir = path.relative(wsRoot, this.backlogPath);
      const loader = new CrossBranchTaskLoader(gitService, this, config, wsRoot, backlogDir);
      return await loader.loadTasksAcrossBranches();
    } catch (error) {
      // Fallback to local-only on git errors
      log.error('error cross-branch load, using local tasks', error, { root: wsRoot });
      return this.getTasks();
    }
  }

  /**
   * Parse a single task file
   */
  async parseTaskFile(filePath: string): Promise<Task | undefined> {
    if (!fs.existsSync(filePath)) {
      return undefined;
    }

    const content = fs.readFileSync(filePath, 'utf-8');
    return this.parseTaskContent(content, filePath);
  }

  /**
   * Parse task content from markdown with YAML frontmatter
   */
  parseTaskContent(content: string, filePath: string): Task | undefined {
    return parseTaskContent(content, filePath, this.cachedConfig?.statuses);
  }

  /**
   * Resolve a raw milestone input (ID, title, or partial match) to a canonical milestone ID.
   * Convenience async wrapper around resolveMilestoneValue that fetches milestones internally.
   */
  async resolveMilestone(raw: string | null | undefined): Promise<string | undefined> {
    const normalized = String(raw || '').trim();
    if (!normalized) return undefined;
    const milestones = await this.getMilestones();
    return this.resolveMilestoneValue(normalized, milestones);
  }

  resolveMilestoneValue(
    rawMilestone: string | undefined,
    milestones: Milestone[]
  ): string | undefined {
    return resolveMilestoneValue(rawMilestone, milestones);
  }

  /**
   * Get all documents from backlog/docs/ (supports subdirectories)
   */
  async getDocuments(): Promise<BacklogDocument[]> {
    return docs.getDocuments(this.backlogPath);
  }

  /**
   * Get a single document by ID
   */
  async getDocument(docId: string): Promise<BacklogDocument | undefined> {
    const all = await this.getDocuments();
    return all.find((d) => d.id === docId);
  }

  /**
   * Get all decisions from backlog/decisions/
   */
  async getDecisions(): Promise<BacklogDecision[]> {
    return docs.getDecisions(this.backlogPath);
  }

  /**
   * Get a single decision by ID
   */
  async getDecision(decisionId: string): Promise<BacklogDecision | undefined> {
    const decisions = await this.getDecisions();
    return decisions.find((d) => d.id === decisionId);
  }

  parseDocumentFile(filePath: string): BacklogDocument | undefined {
    return docs.parseDocumentFile(filePath);
  }

  parseDocumentContent(content: string, filePath: string): BacklogDocument | undefined {
    return docs.parseDocumentContent(content, filePath);
  }

  parseDecisionFile(filePath: string): BacklogDecision | undefined {
    return docs.parseDecisionFile(filePath);
  }

  parseDecisionContent(content: string, filePath: string): BacklogDecision | undefined {
    return docs.parseDecisionContent(content, filePath);
  }
}
