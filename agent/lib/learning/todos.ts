import { createHash, randomUUID } from "node:crypto";

import { knowledgeStore } from "./s3-store.js";
import type { KnowledgeStore } from "./store.js";
import type {
  MemoryScope,
  TodoCandidate,
  TodoListOptions,
  TodoPriority,
  TodoRecord,
  TodoSearchResult,
  TodoStatus,
  TodoUpdatePatch,
} from "./types.js";

// Todo storage is intentionally single-user for this app. S3KnowledgeStore prepends
// S3_KNOWLEDGE_PREFIX, so these keys resolve to <S3_KNOWLEDGE_PREFIX>/todos/...
const TODOS_DIR = "todos";
const ITEMS_DIR = `${TODOS_DIR}/items`;
const INDEX_FILE = `${TODOS_DIR}/index.md`;
const LOG_FILE = `${TODOS_DIR}/log.md`;
const MAX_NOTES_BYTES = 16_000;
const MAX_INDEX_TODOS = 200;
const MAX_ITEM_SCAN = 2_000;

const TODO_STATUSES = new Set<TodoStatus>(["open", "in_progress", "blocked", "done"]);
const TODO_PRIORITIES = new Set<TodoPriority>(["low", "normal", "high", "urgent"]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const FRONTMATTER_PATTERN = /^---\n([\s\S]*?)\n---\n\n?/;

interface TodoMetadata {
  readonly id: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly dueDate?: string;
  readonly project?: string;
  readonly source?: string;
  readonly status: TodoStatus;
  readonly priority: TodoPriority;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly contentSha256: string;
}

function itemKey(_scope: MemoryScope, id: string): string {
  assertUuid(id, "todoId");
  return `${ITEMS_DIR}/${id}.md`;
}

function indexKey(_scope: MemoryScope): string {
  return INDEX_FILE;
}

function logKey(_scope: MemoryScope): string {
  return LOG_FILE;
}

function nowIso(): string {
  return new Date().toISOString();
}

function assertUuid(id: string, fieldName = "id"): void {
  if (!UUID_PATTERN.test(id)) throw new Error(`${fieldName} muss eine UUID sein.`);
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  const normalized = (tags ?? []).map((tag) => {
    const clean = tag.trim().toLowerCase().replace(/\s+/g, "-");
    if (!clean) return "";
    if (/\r|\n|\0|[\\/]/.test(clean) || clean === "." || clean === "..") {
      throw new Error("Todo-Tags dürfen keine Pfad- oder Steuerzeichen enthalten.");
    }
    if (clean.length > 40) throw new Error("Ein Todo-Tag ist zu lang.");
    return clean;
  });
  return [...new Set(normalized.filter(Boolean))].slice(0, 12);
}

function validateTitle(title: string): string {
  const clean = title.trim();
  if (!clean) throw new Error("Ein Todo braucht einen Titel.");
  if (/\r|\n/.test(clean)) throw new Error("Der Todo-Titel darf nur eine Zeile enthalten.");
  if (clean.length > 160) throw new Error("Der Todo-Titel ist zu lang.");
  return clean;
}

function validateNotes(notes: string | undefined): string {
  const clean = (notes ?? "").trim();
  if (Buffer.byteLength(clean, "utf8") > MAX_NOTES_BYTES) throw new Error("Die Todo-Notizen sind zu lang.");
  return clean;
}

function validateSingleLine(value: string | undefined, fieldName: string): string | undefined {
  const clean = value?.trim();
  if (!clean) return undefined;
  if (/\r|\n/.test(clean)) throw new Error(`${fieldName} darf nur eine Zeile enthalten.`);
  if (clean.length > 120) throw new Error(`${fieldName} ist zu lang.`);
  return clean;
}

function validateDueDate(value: string | undefined): string | undefined {
  const clean = value?.trim();
  if (!clean) return undefined;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) throw new Error("dueDate muss das Format YYYY-MM-DD haben.");
  const [yearText, monthText, dayText] = clean.split("-");
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error("dueDate ist kein gültiges Datum.");
  }
  return clean;
}

function normalizeStatus(status: TodoStatus | undefined): TodoStatus {
  return status && TODO_STATUSES.has(status) ? status : "open";
}

function normalizePriority(priority: TodoPriority | undefined): TodoPriority {
  return priority && TODO_PRIORITIES.has(priority) ? priority : "normal";
}

function validateCandidate(candidate: TodoCandidate): Required<Pick<TodoCandidate, "title" | "notes" | "tags" | "status" | "priority">> &
  Pick<TodoCandidate, "dueDate" | "project" | "source"> {
  return {
    title: validateTitle(candidate.title),
    notes: validateNotes(candidate.notes),
    tags: normalizeTags(candidate.tags),
    dueDate: validateDueDate(candidate.dueDate),
    project: validateSingleLine(candidate.project, "project"),
    source: validateSingleLine(candidate.source, "source"),
    status: normalizeStatus(candidate.status),
    priority: normalizePriority(candidate.priority),
  };
}

function canonicalHashInput(record: Omit<TodoRecord, "contentSha256">): string {
  return JSON.stringify({
    id: record.id,
    title: record.title,
    notes: record.notes,
    tags: normalizeTags(record.tags),
    dueDate: record.dueDate,
    project: record.project,
    source: record.source,
    status: record.status,
    priority: record.priority,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
  });
}

function computeContentSha256(record: Omit<TodoRecord, "contentSha256">): string {
  return createHash("sha256").update(canonicalHashInput(record)).digest("hex");
}

function withContentSha256(record: Omit<TodoRecord, "contentSha256">): TodoRecord {
  return { ...record, contentSha256: computeContentSha256(record) };
}

function renderTodo(record: TodoRecord): string {
  const metadata: TodoMetadata = {
    id: record.id,
    title: record.title,
    tags: normalizeTags(record.tags),
    dueDate: record.dueDate,
    project: record.project,
    source: record.source,
    status: record.status,
    priority: record.priority,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    completedAt: record.completedAt,
    contentSha256: record.contentSha256,
  };

  return `---\n${JSON.stringify(metadata, null, 2)}\n---\n\n# ${record.title}\n\n${record.notes.trim()}\n`;
}

function parseTodo(markdown: string): TodoRecord | null {
  const match = markdown.match(FRONTMATTER_PATTERN);
  if (!match) return null;

  try {
    const metadata = JSON.parse(match[1] ?? "{}") as Partial<TodoMetadata>;
    if (typeof metadata.id !== "string" || !UUID_PATTERN.test(metadata.id)) return null;
    if (typeof metadata.title !== "string" || !metadata.title.trim()) return null;

    const body = markdown.slice(match[0].length).replace(/^# .*\n\n?/, "").trim();
    const base = {
      id: metadata.id,
      title: validateTitle(metadata.title),
      notes: validateNotes(body),
      tags: normalizeTags(Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === "string") : []),
      dueDate: typeof metadata.dueDate === "string" ? validateDueDate(metadata.dueDate) : undefined,
      project: typeof metadata.project === "string" ? validateSingleLine(metadata.project, "project") : undefined,
      source: typeof metadata.source === "string" ? validateSingleLine(metadata.source, "source") : undefined,
      status: normalizeStatus(metadata.status),
      priority: normalizePriority(metadata.priority),
      createdAt: typeof metadata.createdAt === "string" ? metadata.createdAt : nowIso(),
      updatedAt: typeof metadata.updatedAt === "string" ? metadata.updatedAt : nowIso(),
      completedAt: typeof metadata.completedAt === "string" ? metadata.completedAt : undefined,
    } satisfies Omit<TodoRecord, "contentSha256">;

    const computed = withContentSha256({
      ...base,
      completedAt: base.status === "done" ? (base.completedAt ?? base.updatedAt) : undefined,
    });

    return typeof metadata.contentSha256 === "string" && /^[a-f0-9]{64}$/i.test(metadata.contentSha256)
      ? { ...computed, contentSha256: metadata.contentSha256.toLowerCase() }
      : computed;
  } catch {
    return null;
  }
}

function tokenize(text: string): string[] {
  return [
    ...new Set(
      text
        .toLowerCase()
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .split(/[^a-z0-9äöüß]+/i)
        .map((term) => term.trim())
        .filter((term) => term.length >= 2),
    ),
  ];
}

function scoreTodo(todo: TodoRecord, query: string): TodoSearchResult {
  const terms = tokenize(query);
  const haystack = `${todo.title}\n${todo.tags.join(" ")}\n${todo.project ?? ""}\n${todo.source ?? ""}\n${todo.notes}`.toLowerCase();
  const matchedTerms = terms.filter((term) => haystack.includes(term));
  const titleMatches = terms.filter((term) => todo.title.toLowerCase().includes(term)).length;
  return { todo, score: matchedTerms.length + titleMatches * 2, matchedTerms };
}

function statusRank(status: TodoStatus): number {
  switch (status) {
    case "in_progress":
      return 0;
    case "open":
      return 1;
    case "blocked":
      return 2;
    case "done":
      return 3;
  }
}

function priorityRank(priority: TodoPriority): number {
  switch (priority) {
    case "urgent":
      return 0;
    case "high":
      return 1;
    case "normal":
      return 2;
    case "low":
      return 3;
  }
}

function sortTodos(a: TodoRecord, b: TodoRecord): number {
  const statusDelta = statusRank(a.status) - statusRank(b.status);
  if (statusDelta !== 0) return statusDelta;
  if (a.status === "done" && b.status !== "done") return 1;
  if (a.status !== "done" && b.status === "done") return -1;
  const dueA = a.dueDate ?? "9999-99-99";
  const dueB = b.dueDate ?? "9999-99-99";
  const dueDelta = dueA.localeCompare(dueB);
  if (dueDelta !== 0) return dueDelta;
  const priorityDelta = priorityRank(a.priority) - priorityRank(b.priority);
  if (priorityDelta !== 0) return priorityDelta;
  return b.updatedAt.localeCompare(a.updatedAt);
}

function matchesListOptions(todo: TodoRecord, options: TodoListOptions): boolean {
  if (!options.includeDone && !options.statuses?.includes("done") && todo.status === "done") return false;
  if (options.statuses && options.statuses.length > 0 && !options.statuses.includes(todo.status)) return false;
  if (options.tag) {
    const [tag] = normalizeTags([options.tag]);
    if (!tag || !todo.tags.includes(tag)) return false;
  }
  if (options.project && todo.project !== options.project.trim()) return false;
  return true;
}

async function appendLog(scope: MemoryScope, message: string, store: KnowledgeStore): Promise<void> {
  const key = logKey(scope);
  const previous = (await store.getText(key)) ?? `# Todo log\n\n`;
  const line = `- ${nowIso()} — ${message}\n`;
  const lines = `${previous.trimEnd()}\n${line}`.split("\n");
  const header = lines.slice(0, 2);
  const recent = lines.slice(2).slice(-300);
  await store.putText(key, `${[...header, ...recent].join("\n").trimEnd()}\n`);
}

async function rebuildIndex(scope: MemoryScope, store: KnowledgeStore): Promise<void> {
  const todos = await listTodos(scope, { includeDone: false, limit: MAX_INDEX_TODOS }, store);
  const rows = todos.map((todo) => {
    const tags = todo.tags.join(", ") || "-";
    const due = todo.dueDate ? `; due: ${todo.dueDate}` : "";
    const project = todo.project ? `; project: ${todo.project}` : "";
    return `- [${todo.id}](items/${todo.id}.md) — ${todo.title} (${todo.status}; ${todo.priority}${due}${project}; tags: ${tags}; updated ${todo.updatedAt})`;
  });

  await store.putText(
    indexKey(scope),
    `# Todo index\n\nScope: ${scope.userScope}\nUpdated: ${nowIso()}\n\n${rows.length ? rows.join("\n") : "No active todos."}\n`,
  );
}

async function updateDerivedFiles(scope: MemoryScope, logMessage: string, store: KnowledgeStore): Promise<void> {
  try {
    await rebuildIndex(scope, store);
    await appendLog(scope, logMessage, store);
  } catch (error) {
    console.warn("todo-derived-file-update-failed", {
      scope: scope.userScope,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function readTodoIndex(scope: MemoryScope, store: KnowledgeStore = knowledgeStore): Promise<string> {
  return (await store.getText(indexKey(scope))) ?? "# Todo index\n\nNo active todos.";
}

export async function listTodos(
  scope: MemoryScope,
  options: TodoListOptions = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<TodoRecord[]> {
  const requestedLimit = Math.max(options.limit ?? 100, 1);
  const scanLimit = Math.min(Math.max(requestedLimit * 8, 300), MAX_ITEM_SCAN);
  const objects = await store.list(`${ITEMS_DIR}/`, scanLimit);
  const todos: TodoRecord[] = [];

  for (const object of objects.filter((entry) => entry.key.endsWith(".md"))) {
    const markdown = await store.getText(object.key);
    if (!markdown) continue;
    const todo = parseTodo(markdown);
    if (!todo) continue;
    if (!matchesListOptions(todo, options)) continue;
    todos.push(todo);
  }

  return todos.sort(sortTodos).slice(0, options.limit ?? 100);
}

export async function getTodo(scope: MemoryScope, id: string, store: KnowledgeStore = knowledgeStore): Promise<TodoRecord | null> {
  const markdown = await store.getText(itemKey(scope, id));
  return markdown ? parseTodo(markdown) : null;
}

export async function searchTodos(
  scope: MemoryScope,
  query: string,
  options: TodoListOptions = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<TodoSearchResult[]> {
  const todos = await listTodos(scope, { ...options, includeDone: options.includeDone, limit: 300 }, store);
  return todos
    .map((todo) => scoreTodo(todo, query))
    .filter((result) => result.score > 0 || query.trim().length === 0)
    .sort((a, b) => b.score - a.score || sortTodos(a.todo, b.todo))
    .slice(0, options.limit ?? 10);
}

export async function createTodo(
  scope: MemoryScope,
  candidate: TodoCandidate,
  store: KnowledgeStore = knowledgeStore,
): Promise<TodoRecord> {
  const clean = validateCandidate(candidate);
  const timestamp = nowIso();
  const status = clean.status;
  const record = withContentSha256({
    id: randomUUID(),
    title: clean.title,
    notes: clean.notes,
    tags: clean.tags,
    dueDate: clean.dueDate,
    project: clean.project,
    source: clean.source,
    status,
    priority: clean.priority,
    createdAt: timestamp,
    updatedAt: timestamp,
    completedAt: status === "done" ? timestamp : undefined,
  });

  await store.putText(itemKey(scope, record.id), renderTodo(record));
  await updateDerivedFiles(scope, `created ${record.id}: ${record.title}`, store);
  return record;
}

export async function updateTodo(
  scope: MemoryScope,
  id: string,
  patch: TodoUpdatePatch,
  options: { readonly expectedUpdatedAt?: string; readonly expectedContentSha256?: string } = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<TodoRecord> {
  const existing = await getTodo(scope, id, store);
  if (!existing) throw new Error("Das zu aktualisierende Todo wurde nicht gefunden.");
  if (options.expectedUpdatedAt && existing.updatedAt !== options.expectedUpdatedAt) {
    throw new Error("Das Todo wurde seit dem Lesen geändert (updatedAt stimmt nicht überein). Bitte erneut lesen.");
  }
  if (options.expectedContentSha256 && existing.contentSha256 !== options.expectedContentSha256.toLowerCase()) {
    throw new Error("Das Todo wurde seit dem Lesen geändert (contentSha256 stimmt nicht überein). Bitte erneut lesen.");
  }

  const timestamp = nowIso();
  const nextStatus = patch.status ? normalizeStatus(patch.status) : existing.status;
  const completedAt = nextStatus === "done" ? (existing.status === "done" ? existing.completedAt ?? timestamp : timestamp) : undefined;
  const next = withContentSha256({
    ...existing,
    title: patch.title !== undefined ? validateTitle(patch.title) : existing.title,
    notes: patch.notes !== undefined ? validateNotes(patch.notes) : existing.notes,
    tags: patch.tags !== undefined ? normalizeTags(patch.tags) : existing.tags,
    dueDate: patch.dueDate === null ? undefined : patch.dueDate !== undefined ? validateDueDate(patch.dueDate) : existing.dueDate,
    project: patch.project === null ? undefined : patch.project !== undefined ? validateSingleLine(patch.project, "project") : existing.project,
    source: patch.source === null ? undefined : patch.source !== undefined ? validateSingleLine(patch.source, "source") : existing.source,
    status: nextStatus,
    priority: patch.priority ? normalizePriority(patch.priority) : existing.priority,
    createdAt: existing.createdAt,
    updatedAt: timestamp,
    completedAt,
  });

  await store.putText(itemKey(scope, next.id), renderTodo(next));
  await updateDerivedFiles(scope, `updated ${next.id}: ${next.title}`, store);
  return next;
}

export async function deleteTodo(
  scope: MemoryScope,
  id: string,
  expectedTitle: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<TodoRecord> {
  const existing = await getTodo(scope, id, store);
  if (!existing) throw new Error("Das zu löschende Todo wurde nicht gefunden.");
  if (existing.title.trim() !== expectedTitle.trim()) {
    throw new Error("Der erwartete Titel stimmt nicht mit dem aktuellen Todo überein. Bitte erneut lesen.");
  }

  await store.deleteText(itemKey(scope, id));
  await updateDerivedFiles(scope, `deleted ${existing.id}: ${existing.title}`, store);
  return existing;
}
