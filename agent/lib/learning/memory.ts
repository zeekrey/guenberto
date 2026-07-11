import { randomUUID } from "node:crypto";

import { knowledgeStore } from "./s3-store.js";
import type { KnowledgeStore } from "./store.js";
import type { MemoryCandidate, MemoryRecord, MemoryScope, MemorySearchResult } from "./types.js";

// Memory is intentionally single-user for this app. S3KnowledgeStore prepends
// S3_KNOWLEDGE_PREFIX, so these keys resolve to <S3_KNOWLEDGE_PREFIX>/memory/...
const MEMORY_DIR = "memory";
const CARDS_DIR = `${MEMORY_DIR}/cards`;
const INDEX_FILE = `${MEMORY_DIR}/index.md`;
const LOG_FILE = `${MEMORY_DIR}/log.md`;
const MAX_CARD_BYTES = 16_000;
const MAX_INDEX_MEMORIES = 200;
const MAX_CARD_SCAN = 1_000;

interface CardMetadata {
  readonly id: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly source?: string;
  readonly status: "active" | "archived";
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt?: string;
}

function cardKey(_scope: MemoryScope, id: string): string {
  return `${CARDS_DIR}/${id}.md`;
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

function normalizeTags(tags: readonly string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean))].slice(0, 12);
}

function validateCandidate(candidate: MemoryCandidate): MemoryCandidate {
  const title = candidate.title.trim();
  const content = candidate.content.trim();
  if (!title) throw new Error("Eine Erinnerung braucht einen Titel.");
  if (!content) throw new Error("Eine Erinnerung braucht Inhalt.");
  if (title.length > 160) throw new Error("Der Erinnerungstitel ist zu lang.");
  if (content.length > MAX_CARD_BYTES) throw new Error("Die Erinnerung ist zu lang.");

  return {
    title,
    content,
    tags: normalizeTags(candidate.tags),
    source: candidate.source?.trim() || undefined,
    relatedQuery: candidate.relatedQuery?.trim() || undefined,
  };
}

function renderCard(record: MemoryRecord): string {
  const metadata: CardMetadata = {
    id: record.id,
    title: record.title,
    tags: normalizeTags(record.tags),
    source: record.source,
    status: record.status,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    archivedAt: record.archivedAt,
  };

  return `---\n${JSON.stringify(metadata, null, 2)}\n---\n\n# ${record.title}\n\n${record.content.trim()}\n`;
}

function parseCard(markdown: string): MemoryRecord | null {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n\n?/);
  if (!match) return null;

  try {
    const metadata = JSON.parse(match[1] ?? "{}") as Partial<CardMetadata>;
    if (typeof metadata.id !== "string" || typeof metadata.title !== "string") return null;
    const body = markdown.slice(match[0].length).replace(/^# .*\n\n?/, "").trim();
    return {
      id: metadata.id,
      title: metadata.title,
      content: body,
      tags: Array.isArray(metadata.tags) ? metadata.tags.filter((tag): tag is string => typeof tag === "string") : [],
      source: typeof metadata.source === "string" ? metadata.source : undefined,
      status: metadata.status === "archived" ? "archived" : "active",
      createdAt: typeof metadata.createdAt === "string" ? metadata.createdAt : nowIso(),
      updatedAt: typeof metadata.updatedAt === "string" ? metadata.updatedAt : nowIso(),
      archivedAt: typeof metadata.archivedAt === "string" ? metadata.archivedAt : undefined,
    };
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

function scoreMemory(memory: MemoryRecord, query: string): MemorySearchResult {
  const terms = tokenize(query);
  const haystack = `${memory.title}\n${memory.tags?.join(" ") ?? ""}\n${memory.content}`.toLowerCase();
  const matchedTerms = terms.filter((term) => haystack.includes(term));
  const titleMatches = terms.filter((term) => memory.title.toLowerCase().includes(term)).length;
  return { memory, score: matchedTerms.length + titleMatches * 2, matchedTerms };
}

function sortByUpdatedDesc(a: MemoryRecord, b: MemoryRecord): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

async function appendLog(scope: MemoryScope, message: string, store: KnowledgeStore): Promise<void> {
  const key = logKey(scope);
  const previous = (await store.getText(key)) ?? `# Memory log\n\n`;
  const line = `- ${nowIso()} — ${message}\n`;
  const lines = `${previous.trimEnd()}\n${line}`.split("\n");
  const header = lines.slice(0, 2);
  const recent = lines.slice(2).slice(-200);
  await store.putText(key, `${[...header, ...recent].join("\n").trimEnd()}\n`);
}

async function rebuildIndex(scope: MemoryScope, store: KnowledgeStore): Promise<void> {
  const memories = (await listMemoryCards(scope, { includeArchived: false, limit: MAX_INDEX_MEMORIES }, store)).sort(sortByUpdatedDesc);
  const rows = memories.map((memory) => {
    const tags = normalizeTags(memory.tags).join(", ") || "-";
    return `- [${memory.id}](cards/${memory.id}.md) — ${memory.title} (updated ${memory.updatedAt}; tags: ${tags})`;
  });

  await store.putText(
    indexKey(scope),
    `# Memory index\n\nScope: ${scope.userScope}\nUpdated: ${nowIso()}\n\n${rows.length ? rows.join("\n") : "No active memories."}\n`,
  );
}

export async function readMemoryIndex(scope: MemoryScope, store: KnowledgeStore = knowledgeStore): Promise<string> {
  return (await store.getText(indexKey(scope))) ?? "# Memory index\n\nNo active memories.";
}

export async function listMemoryCards(
  scope: MemoryScope,
  options: { limit?: number; includeArchived?: boolean } = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<MemoryRecord[]> {
  const requestedLimit = Math.max(options.limit ?? 100, 1);
  const scanLimit = Math.min(Math.max(requestedLimit * 5, 200), MAX_CARD_SCAN);
  const objects = await store.list(`${CARDS_DIR}/`, scanLimit);
  const memories: MemoryRecord[] = [];

  for (const object of objects.filter((entry) => entry.key.endsWith(".md"))) {
    const markdown = await store.getText(object.key);
    if (!markdown) continue;
    const memory = parseCard(markdown);
    if (!memory) continue;
    if (!options.includeArchived && memory.status === "archived") continue;
    memories.push(memory);
  }

  return memories.sort(sortByUpdatedDesc).slice(0, options.limit ?? 100);
}

export async function getMemoryCard(
  scope: MemoryScope,
  id: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<MemoryRecord | null> {
  const markdown = await store.getText(cardKey(scope, id));
  return markdown ? parseCard(markdown) : null;
}

export async function searchMemoryCards(
  scope: MemoryScope,
  query: string,
  options: { limit?: number; includeArchived?: boolean } = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<MemorySearchResult[]> {
  const memories = await listMemoryCards(scope, { includeArchived: options.includeArchived, limit: 200 }, store);
  return memories
    .map((memory) => scoreMemory(memory, query))
    .filter((result) => result.score > 0 || query.trim().length === 0)
    .sort((a, b) => b.score - a.score || sortByUpdatedDesc(a.memory, b.memory))
    .slice(0, options.limit ?? 10);
}

export async function saveMemoryCard(
  scope: MemoryScope,
  candidate: MemoryCandidate,
  existingId?: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<MemoryRecord> {
  const clean = validateCandidate(candidate);
  const existing = existingId ? await getMemoryCard(scope, existingId, store) : null;
  if (existingId && !existing) throw new Error("Die zu aktualisierende Erinnerung wurde nicht gefunden.");

  const timestamp = nowIso();
  const record: MemoryRecord = {
    id: existing?.id ?? randomUUID(),
    title: clean.title,
    content: clean.content,
    tags: clean.tags,
    source: clean.source,
    status: "active",
    createdAt: existing?.createdAt ?? timestamp,
    updatedAt: timestamp,
  };

  await store.putText(cardKey(scope, record.id), renderCard(record));
  await updateDerivedFiles(scope, `${existing ? "updated" : "created"} ${record.id}: ${record.title}`, store);
  return record;
}

export async function archiveMemoryCard(
  scope: MemoryScope,
  id: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<MemoryRecord> {
  const existing = await getMemoryCard(scope, id, store);
  if (!existing) throw new Error("Die zu archivierende Erinnerung wurde nicht gefunden.");
  const timestamp = nowIso();
  const archived: MemoryRecord = { ...existing, status: "archived", updatedAt: timestamp, archivedAt: timestamp };
  await store.putText(cardKey(scope, id), renderCard(archived));
  await updateDerivedFiles(scope, `archived ${archived.id}: ${archived.title}`, store);
  return archived;
}

async function updateDerivedFiles(scope: MemoryScope, logMessage: string, store: KnowledgeStore): Promise<void> {
  try {
    await rebuildIndex(scope, store);
    await appendLog(scope, logMessage, store);
  } catch (error) {
    console.warn("memory-derived-file-update-failed", {
      scope: scope.userScope,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}
