import * as path from 'path';
import * as yaml from 'js-yaml';
import type { ChecklistItem, Task, TaskPriority, TaskStatus } from './types';
import { log } from './log';

/**
 * Raw frontmatter structure from YAML parsing
 */
interface RawFrontmatter {
  id?: string;
  title?: string;
  status?: string;
  priority?: string;
  milestone?: string;
  labels?: string[] | string;
  assignee?: string[] | string;
  assignees?: string[] | string;
  dependencies?: string[] | string;
  references?: string[] | string;
  documentation?: string[] | string;
  type?: string;
  parent?: string;
  parent_task_id?: string;
  subtasks?: string[] | string;
  created_date?: string;
  created?: string;
  updated_date?: string;
  done_date?: string;
  updated?: string;
  ordinal?: number;
  reporter?: string;
}

/**
 * Pre-process YAML frontmatter to quote unquoted @-prefixed values
 * in assignee/reporter fields. YAML treats @ as a reserved character,
 * so bare values like `reporter: @alice` cause parse errors.
 * Matches upstream Backlog.md behavior (src/markdown/parser.ts).
 */
function preprocessFrontmatter(raw: string): string {
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const match = line.match(/^(\s*(?:assignee|reporter):\s*)(.*)$/);
      if (!match) return line;

      const prefix = match[1];
      const value = (match[2] ?? '').trim();

      // Inline array — quote any bare @-prefixed entries
      if (value.startsWith('[')) {
        const listMatch = value.match(/^\[(.*)\]\s*(#.*)?$/);
        if (!listMatch) return line;
        const items = (listMatch[1] ?? '')
          .split(',')
          .map((e) => e.trim())
          .filter((e) => e.length > 0);
        const normalized = items.map((entry) => {
          if (entry.startsWith("'") || entry.startsWith('"')) return entry;
          if (entry.startsWith('@'))
            return `"${entry.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
          return entry;
        });
        const comment = listMatch[2] ? ` ${listMatch[2]}` : '';
        return `${prefix}[${normalized.join(', ')}]${comment}`;
      }

      // Bare scalar — quote if not already quoted and not a block indicator
      if (value && !value.startsWith("'") && !value.startsWith('"') && !value.startsWith('-')) {
        return `${prefix}"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
      }
      return line;
    })
    .join('\n');
}

/**
 * Parse task content from markdown with YAML frontmatter
 */
export function parseTaskContent(
  content: string,
  filePath: string,
  statuses?: string[]
): Task | undefined {
  const lines = content.split('\n');

  // Extract ID from filename
  const filename = path.basename(filePath, '.md');
  const idMatch = filename.match(/^([a-zA-Z]+-\d+(?:\.\d+)*)/i);
  const id = idMatch ? idMatch[1].toUpperCase() : filename;

  // Initialize task with defaults
  const task: Task = {
    id,
    title: '',
    status: 'To Do',
    labels: [],
    assignee: [],
    dependencies: [],
    acceptanceCriteria: [],
    definitionOfDone: [],
    filePath,
  };

  // Parse YAML frontmatter if present
  let lineIndex = 0;
  if (lines[0]?.trim() === '---') {
    lineIndex = 1;
    const frontmatterLines: string[] = [];
    while (lineIndex < lines.length && lines[lineIndex]?.trim() !== '---') {
      frontmatterLines.push(lines[lineIndex]);
      lineIndex++;
    }
    lineIndex++; // Skip closing ---

    // Parse frontmatter using js-yaml
    try {
      const frontmatterYaml = preprocessFrontmatter(frontmatterLines.join('\n'));
      const frontmatter = yaml.load(frontmatterYaml) as RawFrontmatter | null;
      if (frontmatter) {
        applyFrontmatter(frontmatter, task, statuses);
      }
    } catch (error) {
      log.error('error task file frontmatter', error, { path: filePath });
    }
  }

  // Parse rest of content for sections
  let currentSection = '';
  const descriptionLines: string[] = [];
  const notesLines: string[] = [];
  const summaryLines: string[] = [];
  const planLines: string[] = [];
  let inDescriptionBlock = false;
  let inStructuredBlock = false;

  for (let i = lineIndex; i < lines.length; i++) {
    const line = lines[i];
    const trimmedLine = line.trim();

    // Inside the description markers every line is description, as the CLI reads it;
    // only the END line leaves the block.
    if (inDescriptionBlock) {
      if (trimmedLine === '<!-- SECTION:DESCRIPTION:END -->') {
        inDescriptionBlock = false;
        currentSection = '';
      } else if (trimmedLine || descriptionLines.length > 0) {
        descriptionLines.push(line);
      }
      continue;
    }

    // Track structured section markers (PLAN, NOTES, FINAL_SUMMARY)
    if (/^<!-- SECTION:(?:PLAN|NOTES|FINAL_SUMMARY):BEGIN -->$/.test(trimmedLine)) {
      inStructuredBlock = true;
      continue;
    }
    if (/^<!-- SECTION:(?:PLAN|NOTES|FINAL_SUMMARY):END -->$/.test(trimmedLine)) {
      inStructuredBlock = false;
      continue;
    }

    // Track description section markers
    // A BEGIN with no END line after it is skipped, and the heading-based parse applies.
    if (trimmedLine === '<!-- SECTION:DESCRIPTION:BEGIN -->') {
      inDescriptionBlock = lines
        .slice(i + 1)
        .some((rest) => rest.trim() === '<!-- SECTION:DESCRIPTION:END -->');
      continue;
    }

    // Parse title from first heading (fallback if not in frontmatter)
    if (trimmedLine.startsWith('# ') && !task.title) {
      const titleMatch = trimmedLine.match(/^#\s+(?:TASK-\d+\s*-\s*)?(.+)$/i);
      if (titleMatch) {
        task.title = titleMatch[1].trim();
      }
      continue;
    }

    // Parse sections — skip header detection when inside structured block markers
    if (trimmedLine.startsWith('## ') && !inStructuredBlock) {
      const sectionName = trimmedLine.substring(3).toLowerCase();

      if (sectionName.includes('description')) {
        currentSection = 'description';
      } else if (sectionName.includes('acceptance criteria')) {
        currentSection = 'acceptance';
      } else if (sectionName.includes('definition of done')) {
        currentSection = 'dod';
      } else if (sectionName.includes('implementation notes') || sectionName === 'notes') {
        currentSection = 'notes';
      } else if (sectionName.includes('plan')) {
        // "## Plan" or "## Implementation Plan" but NOT "## Implementation Notes"
        currentSection = 'plan';
      } else if (sectionName.includes('final summary') || sectionName.includes('summary')) {
        currentSection = 'summary';
      } else {
        currentSection = '';
      }
      continue;
    }

    // Handle section content
    if (currentSection === 'description') {
      if ((trimmedLine || descriptionLines.length > 0) && !trimmedLine.startsWith('<!--')) {
        descriptionLines.push(line);
      }
    } else if (currentSection === 'acceptance') {
      const checkItem = parseChecklistItem(trimmedLine, task.acceptanceCriteria.length + 1);
      if (checkItem) {
        task.acceptanceCriteria.push(checkItem);
      }
    } else if (currentSection === 'dod') {
      const checkItem = parseChecklistItem(trimmedLine, task.definitionOfDone.length + 1);
      if (checkItem) {
        task.definitionOfDone.push(checkItem);
      }
    } else if (
      currentSection === 'notes' &&
      (trimmedLine || notesLines.length > 0) &&
      !trimmedLine.startsWith('<!--')
    ) {
      notesLines.push(line);
    } else if (
      currentSection === 'summary' &&
      (trimmedLine || summaryLines.length > 0) &&
      !trimmedLine.startsWith('<!--')
    ) {
      summaryLines.push(line);
    } else if (
      currentSection === 'plan' &&
      (trimmedLine || planLines.length > 0) &&
      !trimmedLine.startsWith('<!--')
    ) {
      planLines.push(line);
    }
  }

  task.description = descriptionLines.join('\n').trim() || undefined;
  task.implementationNotes = notesLines.join('\n').trim() || undefined;
  task.finalSummary = summaryLines.join('\n').trim() || undefined;
  task.implementationPlan = planLines.join('\n').trim() || undefined;

  return task.title ? task : undefined;
}

/**
 * Apply parsed YAML frontmatter to task object
 */
function applyFrontmatter(fm: RawFrontmatter, task: Task, statuses?: string[]): void {
  if (fm.id) {
    task.id = String(fm.id).toUpperCase();
  }
  if (fm.title) {
    task.title = String(fm.title);
  }
  if (fm.status) {
    task.status = parseStatus(String(fm.status), statuses);
  }
  if (fm.priority) {
    task.priority = parsePriority(String(fm.priority));
  }
  if (fm.milestone) {
    task.milestone = String(fm.milestone);
  }
  if (fm.labels) {
    task.labels = normalizeStringArray(fm.labels);
  }
  if (fm.assignee || fm.assignees) {
    task.assignee = normalizeStringArray(fm.assignee || fm.assignees);
  }
  if (fm.dependencies) {
    task.dependencies = normalizeStringArray(fm.dependencies);
  }
  if (fm.created_date || fm.created) {
    task.createdAt = normalizeDateValue(fm.created_date || fm.created);
  }
  if (fm.updated_date || fm.updated) {
    task.updatedAt = normalizeDateValue(fm.updated_date || fm.updated);
  }
  if (fm.done_date) task.doneAt = normalizeDateValue(fm.done_date);
  if (fm.parent_task_id || fm.parent) {
    task.parentTaskId = String(fm.parent_task_id || fm.parent);
  }
  if (fm.subtasks) {
    task.subtasks = normalizeStringArray(fm.subtasks);
  }
  if (fm.references) {
    task.references = normalizeStringArray(fm.references);
  }
  if (fm.documentation) {
    task.documentation = normalizeStringArray(fm.documentation);
  }
  if (fm.type) {
    task.type = String(fm.type);
  }
  if (fm.reporter) {
    task.reporter = String(fm.reporter);
  }
  if (typeof fm.ordinal === 'number') {
    task.ordinal = fm.ordinal;
  }
}

/**
 * Normalize a value that could be a string or string array into a string array
 */
export function normalizeStringArray(value: string | string[] | undefined): string[] {
  if (!value) return [];
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  return [String(value).trim()].filter(Boolean);
}

/**
 * Normalize a date value that may be a Date object (from yaml.load)
 * or a string. Preserves HH:mm time when present. Handles legacy formats
 * (DD-MM-YY, DD/MM/YY, DD.MM.YY) for upstream compatibility.
 */
export function normalizeDateValue(value: unknown): string {
  if (!value) return '';
  if (value instanceof Date) {
    const hours = value.getUTCHours();
    const minutes = value.getUTCMinutes();
    const seconds = value.getUTCSeconds();
    if (hours === 0 && minutes === 0 && seconds === 0) {
      return value.toISOString().slice(0, 10);
    }
    return value.toISOString().slice(0, 16).replace('T', ' ');
  }
  const str = String(value)
    .trim()
    .replace(/^['"]|['"]$/g, '');
  if (!str) return '';

  // YYYY-MM-DD HH:mm (already correct)
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(str)) return str;

  // YYYY-MM-DDTHH:mm → convert T to space
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(str)) return str.replace('T', ' ');

  // YYYY-MM-DD (standard)
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;

  // Legacy: DD-MM-YY
  let match = str.match(/^(\d{2})-(\d{2})-(\d{2})$/);
  if (match) return `20${match[3]}-${match[2]}-${match[1]}`;

  // Legacy: DD/MM/YY
  match = str.match(/^(\d{2})\/(\d{2})\/(\d{2})$/);
  if (match) return `20${match[3]}-${match[2]}-${match[1]}`;

  // Legacy: DD.MM.YY
  match = str.match(/^(\d{2})\.(\d{2})\.(\d{2})$/);
  if (match) return `20${match[3]}-${match[2]}-${match[1]}`;

  return str;
}

function parseStatus(value: string, statuses?: string[]): TaskStatus {
  const cleanValue = value.replace(/^[○◒●◑]\s*/, '');
  const lower = cleanValue.toLowerCase();

  // Normalize known statuses
  if (lower.includes('done') || lower.includes('complete')) return 'Done';
  if (lower.includes('progress')) return 'In Progress';
  if (lower.includes('draft')) return 'Draft';
  if (lower === 'to do' || lower === 'todo') return 'To Do';

  // Case-insensitive match against configured statuses
  if (statuses) {
    const match = statuses.find((s) => s.toLowerCase() === lower);
    if (match) return match;
  }

  // Preserve custom statuses as-is
  return cleanValue;
}

function parsePriority(value: string): TaskPriority | undefined {
  const lower = value.toLowerCase();
  if (lower.includes('high')) return 'high';
  if (lower.includes('medium')) return 'medium';
  if (lower.includes('low')) return 'low';
  return undefined;
}

function parseChecklistItem(line: string, fallbackIndex: number): ChecklistItem | undefined {
  // Match patterns like "- [ ] #1 Item text" or "- [x] Item text"
  const match = line.match(/^-\s*\[([ xX])\]\s*(?:#(\d+)\s+)?(.+)$/);
  if (!match) return undefined;

  return {
    id: match[2] ? parseInt(match[2], 10) : fallbackIndex,
    checked: match[1].toLowerCase() === 'x',
    text: match[3].trim(),
  };
}
