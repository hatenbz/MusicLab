#!/usr/bin/env node
// Syncs the README roadmap block from a Todoist project.
//
// Usage:
//   TODOIST_API_TOKEN=... [TODOIST_PROJECT=MusicLab] node scripts/sync-roadmap.mjs
//
// The project can be selected by name (case-insensitive) or id. The README
// block between the roadmap markers is replaced in place; everything outside
// the markers is left untouched.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const API_BASE = process.env.TODOIST_API_BASE || 'https://api.todoist.com/api/v1';
const START_MARKER = '<!-- roadmap:start -->';
const END_MARKER = '<!-- roadmap:end -->';
const GENERATED_NOTE =
  '<!-- Auto-generated from Todoist by scripts/sync-roadmap.mjs — do not edit manually. -->';

function cleanText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

/// Render active tasks as markdown, grouped by Todoist section (section order)
/// with subtasks nested under their parent.
export function renderRoadmap({ sections = [], tasks = [] }) {
  const sectionIds = new Set(sections.map((s) => s.id));
  const taskIds = new Set(tasks.map((t) => t.id));

  const childrenByParent = new Map();
  for (const task of tasks) {
    if (!task.parent_id) continue;
    if (!childrenByParent.has(task.parent_id)) childrenByParent.set(task.parent_id, []);
    childrenByParent.get(task.parent_id).push(task);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => (a.child_order ?? 0) - (b.child_order ?? 0));
  }

  const roots = tasks
    .filter((t) => !t.parent_id || !taskIds.has(t.parent_id))
    .sort((a, b) => (a.child_order ?? 0) - (b.child_order ?? 0));

  const lines = [];
  const renderTask = (task, depth) => {
    const content = cleanText(task.content);
    if (!content) return;
    lines.push(`${'  '.repeat(depth)}- [ ] ${content}`);
    for (const child of childrenByParent.get(task.id) ?? []) {
      renderTask(child, depth + 1);
    }
  };

  const rootsBySection = new Map();
  const unsectioned = [];
  for (const task of roots) {
    if (task.section_id && sectionIds.has(task.section_id)) {
      if (!rootsBySection.has(task.section_id)) rootsBySection.set(task.section_id, []);
      rootsBySection.get(task.section_id).push(task);
    } else {
      unsectioned.push(task);
    }
  }

  for (const task of unsectioned) renderTask(task, 0);

  const orderedSections = [...sections].sort(
    (a, b) => (a.section_order ?? 0) - (b.section_order ?? 0)
  );
  for (const section of orderedSections) {
    const sectionTasks = rootsBySection.get(section.id) ?? [];
    if (sectionTasks.length === 0) continue;
    const name = cleanText(section.name);
    if (!name) continue;
    if (lines.length > 0) lines.push('');
    lines.push(`### ${name}`);
    for (const task of sectionTasks) renderTask(task, 0);
  }

  return lines.length > 0 ? lines.join('\n') : '_No open items._';
}

/// Replace the block between the roadmap markers in `readme`.
export function replaceRoadmapBlock(readme, body) {
  const startIndex = readme.indexOf(START_MARKER);
  const endIndex = readme.indexOf(END_MARKER);
  if (startIndex === -1 || endIndex === -1 || endIndex < startIndex) {
    throw new Error(
      `README.md is missing the roadmap markers (${START_MARKER} ... ${END_MARKER}).`
    );
  }
  const replacement = [
    START_MARKER,
    GENERATED_NOTE,
    '',
    body.trimEnd(),
    END_MARKER,
  ].join('\n');
  return (
    readme.slice(0, startIndex) +
    replacement +
    readme.slice(endIndex + END_MARKER.length)
  );
}

export function findProject(projects, selector) {
  const wanted = String(selector ?? 'MusicLab').trim();
  const byId = projects.find((p) => String(p.id) === wanted);
  if (byId) return byId;
  const exact = projects.find((p) => p.name === wanted);
  if (exact) return exact;
  const lower = wanted.toLowerCase();
  return projects.find((p) => (p.name ?? '').toLowerCase() === lower) ?? null;
}

async function todoistFetch(token, endpoint, params = {}) {
  const url = new URL(`${API_BASE}${endpoint}`);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
  }
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const detail = text ? `: ${text.slice(0, 200)}` : '';
    throw new Error(`Todoist ${res.status} ${res.statusText} for ${endpoint}${detail}`);
  }
  return res.json();
}

async function fetchAll(token, endpoint, params = {}) {
  const results = [];
  let cursor = null;
  do {
    const page = await todoistFetch(token, endpoint, { ...params, limit: 200, cursor });
    results.push(...(page.results ?? []));
    cursor = page.next_cursor ?? null;
  } while (cursor);
  return results;
}

async function main() {
  const token = process.env.TODOIST_API_TOKEN;
  if (!token) {
    throw new Error('TODOIST_API_TOKEN is not set.');
  }
  const selector = process.env.TODOIST_PROJECT || 'MusicLab';

  const projects = await fetchAll(token, '/projects');
  const project = findProject(projects, selector);
  if (!project) {
    const names = projects.map((p) => p.name).filter(Boolean).sort().join(', ');
    throw new Error(
      `Todoist project "${selector}" not found.${names ? ` Available projects: ${names}` : ''}`
    );
  }

  const [sections, tasks] = await Promise.all([
    fetchAll(token, '/sections', { project_id: project.id }),
    fetchAll(token, '/tasks', { project_id: project.id }),
  ]);

  const body = renderRoadmap({ sections, tasks });
  const readmePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    'README.md'
  );
  const readme = await readFile(readmePath, 'utf8');
  const next = replaceRoadmapBlock(readme, body);
  if (next === readme) {
    console.log('README.md roadmap already up to date.');
    return;
  }
  await writeFile(readmePath, next);
  console.log(`README.md roadmap updated from Todoist project "${project.name}".`);
}

const isMain =
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
