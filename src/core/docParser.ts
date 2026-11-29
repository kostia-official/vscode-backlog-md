import * as fs from 'fs';
import * as path from 'path';
import * as yaml from 'js-yaml';
import type { BacklogDecision, BacklogDocument, DecisionStatus, DocumentType } from './types';
import { normalizeDateValue, normalizeStringArray } from './taskContentParser';

/**
 * Get all documents from backlog/docs/ (supports subdirectories)
 */
export function getDocuments(backlogPath: string): BacklogDocument[] {
  const docsPath = path.join(backlogPath, 'docs');
  if (!fs.existsSync(docsPath)) return [];

  const files = getMarkdownFilesRecursive(docsPath);
  const documents: BacklogDocument[] = [];

  for (const filePath of files) {
    try {
      const doc = parseDocumentFile(filePath);
      if (doc) documents.push(doc);
    } catch (error) {
      console.error(`[Backlog.md Parser] Error parsing document file ${filePath}:`, error);
    }
  }

  return documents.sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Get all decisions from backlog/decisions/
 */
export function getDecisions(backlogPath: string): BacklogDecision[] {
  const decisionsPath = path.join(backlogPath, 'decisions');
  if (!fs.existsSync(decisionsPath)) return [];

  const files = fs.readdirSync(decisionsPath).filter((f) => f.endsWith('.md'));
  const decisions: BacklogDecision[] = [];

  for (const file of files) {
    try {
      const filePath = path.join(decisionsPath, file);
      const decision = parseDecisionFile(filePath);
      if (decision) decisions.push(decision);
    } catch (error) {
      console.error(`[Backlog.md Parser] Error parsing decision file ${file}:`, error);
    }
  }

  return decisions.sort((a, b) => {
    const aNum = parseInt(a.id.replace(/\D/g, ''), 10) || 0;
    const bNum = parseInt(b.id.replace(/\D/g, ''), 10) || 0;
    return aNum - bNum;
  });
}

/**
 * Recursively get all .md files from a directory
 */
function getMarkdownFilesRecursive(dirPath: string): string[] {
  const results: string[] = [];
  if (!fs.existsSync(dirPath)) return results;

  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...getMarkdownFilesRecursive(fullPath));
    } else if (entry.name.endsWith('.md')) {
      results.push(fullPath);
    }
  }
  return results;
}

/**
 * Parse a document file from backlog/docs/
 */
export function parseDocumentFile(filePath: string): BacklogDocument | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const content = fs.readFileSync(filePath, 'utf-8');
  return parseDocumentContent(content, filePath);
}

/**
 * Parse document content from markdown with YAML frontmatter
 */
export function parseDocumentContent(
  content: string,
  filePath: string
): BacklogDocument | undefined {
  const lines = content.split('\n');

  // Extract ID from filename (doc-N pattern)
  const filename = path.basename(filePath, '.md');
  const idMatch = filename.match(/^(doc-\d+)/i);
  const id = idMatch ? idMatch[1].toUpperCase() : filename;

  const doc: BacklogDocument = {
    id,
    title: '',
    tags: [],
    content: '',
    filePath,
  };

  // Parse YAML frontmatter
  let lineIndex = 0;
  if (lines[0]?.trim() === '---') {
    lineIndex = 1;
    const frontmatterLines: string[] = [];
    while (lineIndex < lines.length && lines[lineIndex]?.trim() !== '---') {
      frontmatterLines.push(lines[lineIndex]);
      lineIndex++;
    }
    lineIndex++; // Skip closing ---

    try {
      const fm = yaml.load(frontmatterLines.join('\n')) as Record<string, unknown> | null;
      if (fm) {
        if (fm.id) doc.id = String(fm.id).toUpperCase();
        if (fm.title) doc.title = String(fm.title);
        if (fm.type) doc.type = String(fm.type) as DocumentType;
        if (fm.tags) doc.tags = normalizeStringArray(fm.tags as string | string[]);
        if (fm.created_date || fm.created)
          doc.createdAt = normalizeDateValue(fm.created_date || fm.created);
        if (fm.updated_date || fm.updated)
          doc.updatedAt = normalizeDateValue(fm.updated_date || fm.updated);
      }
    } catch (error) {
      console.error(
        `[Backlog.md Parser] Error parsing document frontmatter in ${filePath}:`,
        error
      );
    }
  }

  // Body is everything after frontmatter
  const bodyLines = lines.slice(lineIndex);
  doc.content = bodyLines.join('\n').trim();

  // Extract title from first heading if not in frontmatter
  if (!doc.title) {
    const titleLine = bodyLines.find((l) => l.trim().startsWith('# '));
    if (titleLine) {
      doc.title = titleLine.trim().replace(/^#\s+/, '');
    }
  }

  // Fall back to filename-based title
  if (!doc.title) {
    doc.title = filename.replace(/^doc-\d+\s*-\s*/i, '').replace(/-/g, ' ');
  }

  return doc.title ? doc : undefined;
}

/**
 * Parse a decision file from backlog/decisions/
 */
export function parseDecisionFile(filePath: string): BacklogDecision | undefined {
  if (!fs.existsSync(filePath)) return undefined;
  const content = fs.readFileSync(filePath, 'utf-8');
  return parseDecisionContent(content, filePath);
}

/**
 * Parse decision content from markdown with YAML frontmatter
 */
export function parseDecisionContent(
  content: string,
  filePath: string
): BacklogDecision | undefined {
  const lines = content.split('\n');

  // Extract ID from filename (decision-N pattern)
  const filename = path.basename(filePath, '.md');
  const idMatch = filename.match(/^(decision-\d+)/i);
  const id = idMatch ? idMatch[1].toUpperCase() : filename;

  const decision: BacklogDecision = {
    id,
    title: '',
    filePath,
  };

  // Parse YAML frontmatter
  let lineIndex = 0;
  if (lines[0]?.trim() === '---') {
    lineIndex = 1;
    const frontmatterLines: string[] = [];
    while (lineIndex < lines.length && lines[lineIndex]?.trim() !== '---') {
      frontmatterLines.push(lines[lineIndex]);
      lineIndex++;
    }
    lineIndex++; // Skip closing ---

    try {
      const fm = yaml.load(frontmatterLines.join('\n')) as Record<string, unknown> | null;
      if (fm) {
        if (fm.id) decision.id = String(fm.id).toUpperCase();
        if (fm.title) decision.title = String(fm.title);
        if (fm.date) decision.date = normalizeDateValue(fm.date);
        if (fm.status) decision.status = String(fm.status).toLowerCase() as DecisionStatus;
      }
    } catch (error) {
      console.error(
        `[Backlog.md Parser] Error parsing decision frontmatter in ${filePath}:`,
        error
      );
    }
  }

  // Parse body sections (Context, Decision, Consequences, Alternatives)
  let currentSection = '';
  const sections: Record<string, string[]> = {
    context: [],
    decision: [],
    consequences: [],
    alternatives: [],
  };

  // A section starts only on an exact `## Context|Decision|Consequences|Alternatives`
  // line outside a code fence; any other heading is content of the current section.
  let fence: string | undefined;
  const preamble: string[] = [];
  for (let i = lineIndex; i < lines.length; i++) {
    const line = lines[i];
    const trimmedLine = line.trim();

    // A fence closes only on a bare run of its own char, at least as long.
    const marker = /^(`{3,}|~{3,})/.exec(trimmedLine)?.[1];
    if (fence) {
      const closes = trimmedLine === marker && marker[0] === fence[0];
      if (closes && marker.length >= fence.length) fence = undefined;
    } else if (marker) {
      fence = marker;
    } else {
      // Before the first section, a `# ` line is the title: taken when the
      // frontmatter has none, skipped when it repeats it.
      if (!currentSection && trimmedLine.startsWith('# ')) {
        const heading = trimmedLine.replace(/^#\s+/, '');
        if (!decision.title) decision.title = heading;
        if (heading === decision.title) continue;
      }

      const heading = /^##\s+(context|decision|consequences|alternatives)$/i.exec(trimmedLine);
      if (heading) {
        currentSection = heading[1].toLowerCase();
        continue;
      }
    }

    (currentSection ? sections[currentSection] : preamble).push(line);
  }

  // Text before the first known section opens Context rather than being dropped.
  decision.context =
    [preamble, sections.context]
      .map((part) => part.join('\n').trim())
      .filter(Boolean)
      .join('\n\n') || undefined;
  decision.decision = sections.decision.join('\n').trim() || undefined;
  decision.consequences = sections.consequences.join('\n').trim() || undefined;
  decision.alternatives = sections.alternatives.join('\n').trim() || undefined;

  // Fall back to filename-based title
  if (!decision.title) {
    decision.title = filename.replace(/^decision-\d+\s*-\s*/i, '').replace(/-/g, ' ');
  }

  return decision.title ? decision : undefined;
}
