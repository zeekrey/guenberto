import { createHash } from "node:crypto";
import path from "node:path/posix";

import { knowledgeStore } from "./s3-store.js";
import type { KnowledgeStore } from "./store.js";
import type { MemoryScope } from "./types.js";

export type KnowledgeSourceType = "url" | "text" | "conversation" | "file";
export type KnowledgePageKind = "source-note" | "topic" | "manual";

export interface KnowledgeSourceInput {
  readonly title: string;
  readonly sourceType: KnowledgeSourceType;
  readonly uri?: string;
  readonly content?: string;
  readonly tags?: readonly string[];
  readonly proposedPageSlug?: string;
  readonly topic?: string;
}

export interface KnowledgePageUpdateInput {
  readonly pageSlug: string;
  readonly title: string;
  readonly content: string;
  readonly reason: string;
  readonly tags?: readonly string[];
}

export interface WikiSourceMetadata {
  readonly id: string;
  readonly title: string;
  readonly sourceType: KnowledgeSourceType;
  readonly uri?: string;
  readonly tags: readonly string[];
  readonly createdAt: string;
  readonly contentSha256?: string;
  readonly pageSlugs: readonly string[];
}

export interface WikiPageMetadata {
  readonly slug: string;
  readonly title: string;
  readonly tags: readonly string[];
  readonly kind: KnowledgePageKind;
  readonly sourceIds?: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface KnowledgePage {
  readonly key: string;
  readonly slug: string;
  readonly title: string;
  readonly content: string;
  readonly markdown: string;
  readonly tags: readonly string[];
  readonly kind: KnowledgePageKind;
  readonly sourceIds: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface KnowledgeChangedFile {
  readonly key: string;
  readonly action: "created" | "updated";
  readonly title?: string;
}

export interface KnowledgeIngestPlan {
  readonly operationId: string;
  readonly sourceId: string;
  readonly title: string;
  readonly sourceType: KnowledgeSourceType;
  readonly uri?: string;
  readonly tags: readonly string[];
  readonly proposedPageSlug?: string;
  readonly topic?: string;
  readonly contentSha256: string;
  readonly rawSourceKey: string;
  readonly pageSlugs: readonly string[];
  readonly pageKeys: readonly string[];
  readonly indexKey: string;
  readonly logKey: string;
  readonly changedFiles: readonly KnowledgeChangedFile[];
  readonly createdAt: string;
}

export interface KnowledgePageUpdatePlan {
  readonly operationId: string;
  readonly pageSlug: string;
  readonly title: string;
  readonly reason: string;
  readonly tags: readonly string[];
  readonly contentSha256: string;
  readonly pageKey: string;
  readonly indexKey: string;
  readonly logKey: string;
  readonly changedFiles: readonly KnowledgeChangedFile[];
  readonly updatedAt: string;
}

export interface KnowledgeIngestResult {
  readonly sourceId: string;
  readonly rawSourceKey: string;
  readonly pageSlugs: readonly string[];
  readonly changedFiles: readonly KnowledgeChangedFile[];
  readonly summary: string;
}

export interface KnowledgeSearchResult {
  readonly kind: "page" | "raw" | "index";
  readonly key: string;
  readonly title: string;
  readonly score: number;
  readonly matchedTerms: readonly string[];
  readonly excerpt: string;
  readonly slug?: string;
  readonly sourceType?: KnowledgeSourceType;
  readonly uri?: string;
  readonly updatedAt?: string;
  readonly createdAt?: string;
}

export interface KnowledgeLintResult {
  readonly brokenLinks: readonly { readonly fromKey: string; readonly target: string; readonly resolvedKey: string }[];
  readonly pagesMissingIndexEntries: readonly string[];
  readonly rawSourcesNotRepresented: readonly string[];
  readonly orphanishPages: readonly string[];
  readonly recommendations: readonly string[];
}

const RAW_DIR = "wiki/raw";
const PAGES_DIR = "wiki/pages";
const INDEX_FILE = "wiki/index.md";
const LOG_FILE = "wiki/log.md";
const MAX_SOURCE_BYTES = 80_000;
const MAX_PAGE_CONTENT_BYTES = 40_000;
const MAX_EXCERPT = 900;
const MAX_SCAN = 700;

function scopePrefix(scope: MemoryScope): string {
  return `users/${scope.userScope}`;
}

export function wikiIndexKey(scope: MemoryScope): string {
  return `${scopePrefix(scope)}/${INDEX_FILE}`;
}

export function wikiLogKey(scope: MemoryScope): string {
  return `${scopePrefix(scope)}/${LOG_FILE}`;
}

export function wikiRawPrefix(scope: MemoryScope): string {
  return `${scopePrefix(scope)}/${RAW_DIR}/`;
}

export function wikiPagesPrefix(scope: MemoryScope): string {
  return `${scopePrefix(scope)}/${PAGES_DIR}/`;
}

export function wikiPageKey(scope: MemoryScope, pageSlug: string): string {
  return `${wikiPagesPrefix(scope)}${safeSlug(pageSlug)}.md`;
}

function nowIso(): string {
  return new Date().toISOString();
}

export function safeSlug(value: string, fallback = "page"): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/\.{2,}/g, ".")
    .replace(/^\.+/, "")
    .replace(/^_+/, "")
    .slice(0, 96)
    .replace(/[.-]+$/g, "");
  return slug && slug !== "." && slug !== ".." ? slug : fallback;
}

function normalizeTags(tags: readonly string[] | undefined): string[] {
  return [...new Set((tags ?? []).map((tag) => safeSlug(tag, "").trim()).filter(Boolean))].slice(0, 16);
}

function clampText(text: string, maxBytes: number): string {
  const clean = text.replace(/\r\n/g, "\n").trim();
  if (Buffer.byteLength(clean, "utf8") <= maxBytes) return clean;
  let output = clean.slice(0, maxBytes);
  while (Buffer.byteLength(output, "utf8") > maxBytes - 80) output = output.slice(0, -100);
  return `${output.trimEnd()}\n\n… [truncated]`;
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function stableHash(value: unknown): string {
  return sha256(JSON.stringify(value));
}

function singleLine(value: string, max = 240): string {
  const clean = value.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

function escapeMarkdownText(value: string): string {
  return singleLine(value).replace(/\\/g, "\\\\").replace(/([`*_{}\[\]<>#|])/g, "\\$1");
}

function escapeMarkdownLinkLabel(value: string): string {
  return singleLine(value).replace(/\\/g, "\\\\").replace(/[\[\]]/g, "\\$&");
}

function escapeMarkdownLinkTarget(value: string): string {
  return value.replace(/[\s)]/g, encodeURIComponent);
}

function renderFrontmatter(metadata: unknown, body: string): string {
  return `---\n${JSON.stringify(metadata, null, 2)}\n---\n\n${body.trim()}\n`;
}

function parseFrontmatter(markdown: string): { metadata: Record<string, unknown>; body: string } {
  const match = markdown.match(/^---\n([\s\S]*?)\n---\n\n?/);
  if (!match) return { metadata: {}, body: markdown.trim() };
  try {
    return { metadata: JSON.parse(match[1] ?? "{}") as Record<string, unknown>, body: markdown.slice(match[0].length).trim() };
  } catch {
    return { metadata: {}, body: markdown.slice(match[0].length).trim() };
  }
}

function titleFromBody(body: string, fallback: string): string {
  const heading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
  return heading || fallback;
}

function parsePage(key: string, markdown: string): KnowledgePage | null {
  const { metadata, body } = parseFrontmatter(markdown);
  const slug = typeof metadata.slug === "string" ? safeSlug(metadata.slug) : safeSlug(path.basename(key, ".md"));
  const title = typeof metadata.title === "string" ? metadata.title : titleFromBody(body, slug);
  const tags = Array.isArray(metadata.tags) ? normalizeTags(metadata.tags.filter((tag): tag is string => typeof tag === "string")) : [];
  const sourceIds = Array.isArray(metadata.sourceIds) ? metadata.sourceIds.filter((id): id is string => typeof id === "string") : [];
  return {
    key,
    slug,
    title,
    content: body.replace(/^# .+\n\n?/, "").trim(),
    markdown,
    tags,
    sourceIds,
    kind: metadata.kind === "source-note" || metadata.kind === "topic" || metadata.kind === "manual" ? metadata.kind : "manual",
    createdAt: typeof metadata.createdAt === "string" ? metadata.createdAt : nowIso(),
    updatedAt: typeof metadata.updatedAt === "string" ? metadata.updatedAt : nowIso(),
  };
}

function parseSourceMarkdown(key: string, markdown: string): { key: string; metadata: WikiSourceMetadata; body: string } | null {
  const { metadata, body } = parseFrontmatter(markdown);
  if (typeof metadata.id !== "string" || typeof metadata.title !== "string" || typeof metadata.sourceType !== "string") return null;
  if (!["url", "text", "conversation", "file"].includes(metadata.sourceType)) return null;
  return {
    key,
    metadata: {
      id: metadata.id,
      title: metadata.title,
      sourceType: metadata.sourceType as KnowledgeSourceType,
      uri: typeof metadata.uri === "string" ? metadata.uri : undefined,
      tags: Array.isArray(metadata.tags) ? normalizeTags(metadata.tags.filter((tag): tag is string => typeof tag === "string")) : [],
      createdAt: typeof metadata.createdAt === "string" ? metadata.createdAt : nowIso(),
      contentSha256: typeof metadata.contentSha256 === "string" ? metadata.contentSha256 : undefined,
      pageSlugs: Array.isArray(metadata.pageSlugs) ? metadata.pageSlugs.filter((slug): slug is string => typeof slug === "string") : [],
    },
    body,
  };
}

function sourceRawKey(scope: MemoryScope, title: string, sourceId: string): string {
  return `${wikiRawPrefix(scope)}${safeSlug(title, "source")}-${sourceId}.md`;
}

function renderRawSource(metadata: WikiSourceMetadata, content: string): string {
  const body = [
    `# ${escapeMarkdownText(metadata.title)}`,
    ``,
    `Source type: ${metadata.sourceType}`,
    metadata.uri ? `URI: ${singleLine(metadata.uri, 2_000)}` : undefined,
    metadata.tags.length ? `Tags: ${metadata.tags.join(", ")}` : undefined,
    ``,
    `## Raw content`,
    ``,
    content || "(No raw content provided; see metadata/URI.)",
  ].filter((line): line is string => line !== undefined).join("\n");
  return renderFrontmatter(metadata, body);
}

function renderPage(metadata: WikiPageMetadata, content: string): string {
  return renderFrontmatter(metadata, `# ${escapeMarkdownText(metadata.title)}\n\n${content.trim()}`);
}

async function existingPage(scope: MemoryScope, slug: string, store: KnowledgeStore): Promise<KnowledgePage | null> {
  const key = wikiPageKey(scope, slug);
  const markdown = await store.getText(key);
  return markdown ? parsePage(key, markdown) : null;
}

function sourceNoteContent(input: KnowledgeSourceInput, rawKey: string, sourceId: string): string {
  const content = clampText(input.content ?? "", 6_000);
  return [
    `Practical source note generated from an ingested ${input.sourceType} source.`,
    ``,
    `- Raw source: [${escapeMarkdownLinkLabel(sourceId)}](../raw/${escapeMarkdownLinkTarget(path.basename(rawKey))})`,
    input.uri ? `- URI: ${singleLine(input.uri, 2_000)}` : undefined,
    input.tags?.length ? `- Tags: ${normalizeTags(input.tags).join(", ")}` : undefined,
    ``,
    `## Notes`,
    ``,
    content ? content : "No content excerpt was supplied. Use the URI/raw source metadata as the reference.",
  ].filter((line): line is string => line !== undefined).join("\n");
}

function topicContent(topic: string, sourceTitle: string, sourceSlug: string, previous?: KnowledgePage): string {
  const link = `- [${escapeMarkdownLinkLabel(sourceTitle)}](${escapeMarkdownLinkTarget(sourceSlug)}.md)`;
  if (!previous) {
    return [`A topic page for collected notes about ${singleLine(topic)}.`, ``, `## Sources`, ``, link].join("\n");
  }
  if (previous.markdown.includes(`](${sourceSlug}.md)`)) return previous.content;
  return `${previous.content.trim()}\n${previous.content.includes("## Sources") ? "" : "\n## Sources\n"}\n${link}`.trim();
}

async function appendLog(scope: MemoryScope, message: string, store: KnowledgeStore, operationId: string): Promise<KnowledgeChangedFile> {
  const key = wikiLogKey(scope);
  const previousRaw = await store.getText(key);
  const marker = `<!-- op:${safeSlug(operationId, "operation")} -->`;
  if (previousRaw?.includes(marker)) return { key, action: "updated", title: "Wiki log" };
  const previous = previousRaw ?? "# Wiki log\n\n";
  const line = `- ${nowIso()} — ${singleLine(message, 500)} ${marker}\n`;
  const lines = `${previous.trimEnd()}\n${line}`.split("\n");
  const header = lines.slice(0, 2);
  const recent = lines.slice(2).slice(-300);
  await store.putText(key, `${[...header, ...recent].join("\n").trimEnd()}\n`);
  return { key, action: previousRaw === null ? "created" : "updated", title: "Wiki log" };
}

async function listKnowledgePagesInternal(scope: MemoryScope, store: KnowledgeStore, mode: "bounded" | "all"): Promise<KnowledgePage[]> {
  const objects = mode === "all" ? await store.listAll(wikiPagesPrefix(scope)) : await store.list(wikiPagesPrefix(scope), MAX_SCAN);
  const pages: KnowledgePage[] = [];
  for (const object of objects.filter((entry) => entry.key.endsWith(".md"))) {
    const markdown = await store.getText(object.key);
    if (!markdown) continue;
    const page = parsePage(object.key, markdown);
    if (page) pages.push(page);
  }
  return pages.sort((a, b) => a.title.localeCompare(b.title));
}

export async function listKnowledgePages(scope: MemoryScope, store: KnowledgeStore = knowledgeStore): Promise<KnowledgePage[]> {
  return listKnowledgePagesInternal(scope, store, "bounded");
}

export async function readKnowledgePage(scope: MemoryScope, pageSlug: string, store: KnowledgeStore = knowledgeStore): Promise<KnowledgePage | null> {
  return existingPage(scope, pageSlug, store);
}

async function listRawSources(scope: MemoryScope, store: KnowledgeStore): Promise<ReturnType<typeof parseSourceMarkdown>[]> {
  const objects = await store.list(wikiRawPrefix(scope), MAX_SCAN);
  const sources = [] as ReturnType<typeof parseSourceMarkdown>[];
  for (const object of objects.filter((entry) => entry.key.endsWith(".md"))) {
    const markdown = await store.getText(object.key);
    if (!markdown) continue;
    const source = parseSourceMarkdown(object.key, markdown);
    if (source) sources.push(source);
  }
  return sources;
}

async function rebuildIndex(scope: MemoryScope, store: KnowledgeStore): Promise<KnowledgeChangedFile> {
  const key = wikiIndexKey(scope);
  const previous = await store.getText(key);
  const pages = await listKnowledgePagesInternal(scope, store, "all");
  const rows = pages.map((page) => {
    const tags = page.tags.length ? page.tags.join(", ") : "-";
    return `- [${escapeMarkdownLinkLabel(page.title)}](pages/${escapeMarkdownLinkTarget(page.slug)}.md) — ${page.kind}; updated ${singleLine(page.updatedAt)}; tags: ${tags}`;
  });
  await store.putText(key, `# Wiki index\n\nScope: ${scope.userScope}\nUpdated: ${nowIso()}\n\n${rows.length ? rows.join("\n") : "No wiki pages yet."}\n`);
  return { key, action: previous === null ? "created" : "updated", title: "Wiki index" };
}

function normalizeIngestInput(input: KnowledgeSourceInput): KnowledgeSourceInput {
  return {
    title: singleLine(input.title, 200),
    sourceType: input.sourceType,
    uri: input.uri?.trim() || undefined,
    content: clampText(input.content ?? "", MAX_SOURCE_BYTES),
    tags: normalizeTags(input.tags),
    proposedPageSlug: input.proposedPageSlug ? safeSlug(input.proposedPageSlug, "source") : undefined,
    topic: input.topic ? singleLine(input.topic, 160) : undefined,
  };
}

function normalizePageUpdateInput(input: KnowledgePageUpdateInput): KnowledgePageUpdateInput {
  return {
    pageSlug: safeSlug(input.pageSlug, "page"),
    title: singleLine(input.title, 200),
    content: clampText(input.content, MAX_PAGE_CONTENT_BYTES),
    reason: singleLine(input.reason, 500),
    tags: normalizeTags(input.tags),
  };
}

function effectiveOperationId(kind: "ingest" | "page-update", normalizedInput: unknown, operationId?: string): string {
  return safeSlug(operationId?.trim() || `${kind}-${stableHash(normalizedInput).slice(0, 24)}`, `${kind}-operation`);
}

function comparePlanCore(actual: unknown, expected: unknown): void {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error("Approved wiki write plan does not match the recomputed plan. Re-run the read-only planning tool and resubmit for approval.");
  }
}

function ingestPlanCore(plan: KnowledgeIngestPlan) {
  return {
    operationId: plan.operationId,
    sourceId: plan.sourceId,
    title: plan.title,
    sourceType: plan.sourceType,
    uri: plan.uri,
    tags: plan.tags,
    proposedPageSlug: plan.proposedPageSlug,
    topic: plan.topic,
    contentSha256: plan.contentSha256,
    rawSourceKey: plan.rawSourceKey,
    pageSlugs: plan.pageSlugs,
    pageKeys: plan.pageKeys,
    indexKey: plan.indexKey,
    logKey: plan.logKey,
  };
}

function pageUpdatePlanCore(plan: KnowledgePageUpdatePlan) {
  return {
    operationId: plan.operationId,
    contentSha256: plan.contentSha256,
    pageSlug: plan.pageSlug,
    title: plan.title,
    reason: plan.reason,
    tags: plan.tags,
    pageKey: plan.pageKey,
    indexKey: plan.indexKey,
    logKey: plan.logKey,
  };
}

export async function planKnowledgeIngest(
  scope: MemoryScope,
  input: KnowledgeSourceInput,
  operationId?: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<KnowledgeIngestPlan> {
  const normalized = normalizeIngestInput(input);
  if (!normalized.title) throw new Error("A knowledge source needs a title.");
  const op = effectiveOperationId("ingest", normalized, operationId);
  const sourceId = `src-${stableHash({ op, normalized }).slice(0, 32)}`;
  const sourceSlug = safeSlug(normalized.proposedPageSlug ?? normalized.title, "source");
  const topicSlug = normalized.topic ? safeSlug(normalized.topic, "topic") : undefined;
  const pageSlugs = [...new Set([sourceSlug, topicSlug].filter((slug): slug is string => Boolean(slug)))];
  const rawSourceKey = sourceRawKey(scope, normalized.title, sourceId);
  const pageKeys = pageSlugs.map((slug) => wikiPageKey(scope, slug));
  const existingRaw = await store.getText(rawSourceKey);
  const changedFiles: KnowledgeChangedFile[] = [
    { key: rawSourceKey, action: existingRaw === null ? "created" : "updated", title: normalized.title },
  ];
  for (const slug of pageSlugs) {
    const prior = await existingPage(scope, slug, store);
    changedFiles.push({ key: wikiPageKey(scope, slug), action: prior ? "updated" : "created", title: slug === topicSlug ? normalized.topic : normalized.title });
  }
  changedFiles.push({ key: wikiIndexKey(scope), action: (await store.getText(wikiIndexKey(scope))) === null ? "created" : "updated", title: "Wiki index" });
  changedFiles.push({ key: wikiLogKey(scope), action: (await store.getText(wikiLogKey(scope))) === null ? "created" : "updated", title: "Wiki log" });

  return {
    operationId: op,
    sourceId,
    title: normalized.title,
    sourceType: normalized.sourceType,
    uri: normalized.uri,
    tags: normalized.tags ?? [],
    proposedPageSlug: normalized.proposedPageSlug,
    topic: normalized.topic,
    contentSha256: sha256(normalized.content ?? ""),
    rawSourceKey,
    pageSlugs,
    pageKeys,
    indexKey: wikiIndexKey(scope),
    logKey: wikiLogKey(scope),
    changedFiles,
    createdAt: nowIso(),
  };
}

export async function planKnowledgePageUpdate(
  scope: MemoryScope,
  input: KnowledgePageUpdateInput,
  operationId?: string,
  store: KnowledgeStore = knowledgeStore,
): Promise<KnowledgePageUpdatePlan> {
  const normalized = normalizePageUpdateInput(input);
  if (!normalized.title) throw new Error("A wiki page needs a title.");
  if (!normalized.content) throw new Error("A wiki page needs content.");
  const op = effectiveOperationId("page-update", normalized, operationId);
  const prior = await existingPage(scope, normalized.pageSlug, store);
  const changedFiles: KnowledgeChangedFile[] = [
    { key: wikiPageKey(scope, normalized.pageSlug), action: prior ? "updated" : "created", title: normalized.title },
    { key: wikiIndexKey(scope), action: (await store.getText(wikiIndexKey(scope))) === null ? "created" : "updated", title: "Wiki index" },
    { key: wikiLogKey(scope), action: (await store.getText(wikiLogKey(scope))) === null ? "created" : "updated", title: "Wiki log" },
  ];
  return {
    operationId: op,
    pageSlug: normalized.pageSlug,
    title: normalized.title,
    reason: normalized.reason,
    tags: normalized.tags ?? [],
    contentSha256: sha256(normalized.content),
    pageKey: wikiPageKey(scope, normalized.pageSlug),
    indexKey: wikiIndexKey(scope),
    logKey: wikiLogKey(scope),
    changedFiles,
    updatedAt: nowIso(),
  };
}

export async function ingestKnowledgeSource(
  scope: MemoryScope,
  input: KnowledgeSourceInput & { readonly plan?: KnowledgeIngestPlan },
  store: KnowledgeStore = knowledgeStore,
): Promise<KnowledgeIngestResult> {
  if (!input.plan) throw new Error("ingestKnowledgeSource requires an approved plan from planKnowledgeIngest.");
  const normalized = normalizeIngestInput(input);
  const recomputed = await planKnowledgeIngest(scope, normalized, input.plan.operationId, store);
  comparePlanCore(ingestPlanCore(recomputed), ingestPlanCore(input.plan));

  const title = normalized.title;
  const rawContent = normalized.content ?? "";
  const createdAt = input.plan.createdAt || nowIso();
  const sourceId = input.plan.sourceId;
  const sourceSlug = input.plan.pageSlugs[0] ?? safeSlug(normalized.proposedPageSlug ?? title, "source");
  const rawKey = input.plan.rawSourceKey;
  const metadata: WikiSourceMetadata = {
    id: sourceId,
    title,
    sourceType: normalized.sourceType,
    uri: normalized.uri,
    tags: normalized.tags ?? [],
    createdAt,
    contentSha256: input.plan.contentSha256,
    pageSlugs: input.plan.pageSlugs,
  };

  const changedFiles: KnowledgeChangedFile[] = [];
  const existingRaw = await store.getText(rawKey);
  if (existingRaw !== null) {
    const existing = parseSourceMarkdown(rawKey, existingRaw);
    if (existing?.metadata.contentSha256 !== input.plan.contentSha256 || existing.metadata.id !== sourceId) {
      throw new Error(`Raw source key already exists with different content or source id: ${rawKey}`);
    }
    changedFiles.push({ key: rawKey, action: "updated", title });
  } else {
    await store.putText(rawKey, renderRawSource(metadata, rawContent));
    changedFiles.push({ key: rawKey, action: "created", title });
  }

  const priorSourcePage = await existingPage(scope, sourceSlug, store);
  const sourcePageMeta: WikiPageMetadata = {
    slug: sourceSlug,
    title,
    tags: metadata.tags,
    kind: "source-note",
    sourceIds: [...new Set([...(priorSourcePage?.sourceIds ?? []), sourceId])],
    createdAt: priorSourcePage?.createdAt ?? createdAt,
    updatedAt: createdAt,
  };
  await store.putText(wikiPageKey(scope, sourceSlug), renderPage(sourcePageMeta, sourceNoteContent(normalized, rawKey, sourceId)));
  changedFiles.push({ key: wikiPageKey(scope, sourceSlug), action: priorSourcePage ? "updated" : "created", title });

  if (normalized.topic) {
    const topicSlug = safeSlug(normalized.topic, "topic");
    const priorTopic = await existingPage(scope, topicSlug, store);
    const topicMeta: WikiPageMetadata = {
      slug: topicSlug,
      title: normalized.topic,
      tags: metadata.tags,
      kind: "topic",
      sourceIds: [...new Set([...(priorTopic?.sourceIds ?? []), sourceId])],
      createdAt: priorTopic?.createdAt ?? createdAt,
      updatedAt: createdAt,
    };
    await store.putText(wikiPageKey(scope, topicSlug), renderPage(topicMeta, topicContent(topicMeta.title, title, sourceSlug, priorTopic ?? undefined)));
    changedFiles.push({ key: wikiPageKey(scope, topicSlug), action: priorTopic ? "updated" : "created", title: topicMeta.title });
  }

  changedFiles.push(await rebuildIndex(scope, store));
  changedFiles.push(await appendLog(scope, `ingested source ${sourceId}: ${title}`, store, input.plan.operationId));

  return {
    sourceId,
    rawSourceKey: rawKey,
    pageSlugs: input.plan.pageSlugs,
    changedFiles,
    summary: `Ingested “${title}” into ${input.plan.pageSlugs.length} wiki page(s).`,
  };
}

export async function updateKnowledgePage(
  scope: MemoryScope,
  input: KnowledgePageUpdateInput & { readonly plan?: KnowledgePageUpdatePlan },
  store: KnowledgeStore = knowledgeStore,
): Promise<{ page: KnowledgePage; changedFiles: readonly KnowledgeChangedFile[]; summary: string }> {
  if (!input.plan) throw new Error("updateKnowledgePage requires an approved plan from planKnowledgePageUpdate.");
  const normalized = normalizePageUpdateInput(input);
  const recomputed = await planKnowledgePageUpdate(scope, normalized, input.plan.operationId, store);
  comparePlanCore(pageUpdatePlanCore(recomputed), pageUpdatePlanCore(input.plan));

  const slug = normalized.pageSlug;
  const title = normalized.title;
  const content = normalized.content;
  const prior = await existingPage(scope, slug, store);
  const timestamp = input.plan.updatedAt || nowIso();
  const metadata: WikiPageMetadata = {
    slug,
    title,
    tags: normalized.tags ?? [],
    kind: prior?.kind ?? "manual",
    sourceIds: prior?.sourceIds ?? [],
    createdAt: prior?.createdAt ?? timestamp,
    updatedAt: timestamp,
  };
  const key = wikiPageKey(scope, slug);
  await store.putText(key, renderPage(metadata, content));
  const changedFiles: KnowledgeChangedFile[] = [{ key, action: prior ? "updated" : "created", title }];
  changedFiles.push(await rebuildIndex(scope, store));
  changedFiles.push(await appendLog(scope, `${prior ? "updated" : "created"} page ${slug}: ${title}; reason: ${normalized.reason}`, store, input.plan.operationId));
  const markdown = await store.getText(key);
  const page = parsePage(key, markdown ?? "")!;
  return { page, changedFiles, summary: `${prior ? "Updated" : "Created"} wiki page “${title}”.` };
}

function tokenize(text: string): string[] {
  return [...new Set(text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^a-z0-9äöüß]+/i).map((term) => term.trim()).filter((term) => term.length >= 2))];
}

function excerptFor(text: string, terms: readonly string[], maxLength = MAX_EXCERPT): string {
  const clean = text.replace(/\s+/g, " ").trim();
  const lower = clean.toLowerCase();
  const hit = terms.map((term) => lower.indexOf(term.toLowerCase())).filter((idx) => idx >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, hit - 180);
  const excerpt = clean.slice(start, start + maxLength);
  return `${start > 0 ? "…" : ""}${excerpt}${start + maxLength < clean.length ? "…" : ""}`;
}

function scoreText(query: string, title: string, text: string, tags: readonly string[] = []): { score: number; matchedTerms: string[] } {
  const terms = tokenize(query);
  if (terms.length === 0) return { score: 1, matchedTerms: [] };
  const titleHaystack = title.toLowerCase();
  const haystack = `${title}\n${tags.join(" ")}\n${text}`.toLowerCase();
  const matchedTerms = terms.filter((term) => haystack.includes(term));
  const titleMatches = terms.filter((term) => titleHaystack.includes(term)).length;
  return { score: matchedTerms.length + titleMatches * 3, matchedTerms };
}

export async function searchKnowledge(
  scope: MemoryScope,
  query: string,
  options: { limit?: number; includeRaw?: boolean } = {},
  store: KnowledgeStore = knowledgeStore,
): Promise<KnowledgeSearchResult[]> {
  const limit = Math.min(Math.max(options.limit ?? 8, 1), 20);
  const results: KnowledgeSearchResult[] = [];
  const [pages, index, rawSources] = await Promise.all([
    listKnowledgePages(scope, store),
    store.getText(wikiIndexKey(scope)),
    options.includeRaw === false ? Promise.resolve([]) : listRawSources(scope, store),
  ]);

  for (const page of pages) {
    const scored = scoreText(query, page.title, page.content, page.tags);
    if (scored.score <= 0) continue;
    results.push({
      kind: "page",
      key: page.key,
      slug: page.slug,
      title: page.title,
      score: scored.score,
      matchedTerms: scored.matchedTerms,
      excerpt: excerptFor(page.content, scored.matchedTerms),
      updatedAt: page.updatedAt,
      createdAt: page.createdAt,
    });
  }

  if (index) {
    const scored = scoreText(query, "Wiki index", index);
    if (scored.score > 0) {
      results.push({ kind: "index", key: wikiIndexKey(scope), title: "Wiki index", score: scored.score, matchedTerms: scored.matchedTerms, excerpt: excerptFor(index, scored.matchedTerms) });
    }
  }

  for (const raw of rawSources) {
    if (!raw) continue;
    const scored = scoreText(query, raw.metadata.title, `${raw.metadata.uri ?? ""}\n${raw.body}`, raw.metadata.tags);
    if (scored.score <= 0) continue;
    results.push({
      kind: "raw",
      key: raw.key,
      title: raw.metadata.title,
      score: scored.score,
      matchedTerms: scored.matchedTerms,
      excerpt: excerptFor(raw.body, scored.matchedTerms, 650),
      sourceType: raw.metadata.sourceType,
      uri: raw.metadata.uri,
      createdAt: raw.metadata.createdAt,
    });
  }

  return results.sort((a, b) => b.score - a.score || (b.updatedAt ?? b.createdAt ?? "").localeCompare(a.updatedAt ?? a.createdAt ?? "")).slice(0, limit);
}

function markdownLinks(markdown: string): string[] {
  const links: string[] = [];
  const regex = /\[[^\]]*\]\(([^)]+)\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(markdown))) {
    const target = match[1]?.split("#")[0]?.trim();
    if (target?.endsWith(".md")) links.push(target);
  }
  return links;
}

function resolveWikiLink(scope: MemoryScope, fromKey: string, target: string): string {
  if (target.startsWith("users/")) return target;
  const base = path.dirname(fromKey);
  return path.normalize(path.join(base, target));
}

export async function lintKnowledgeBase(scope: MemoryScope, store: KnowledgeStore = knowledgeStore): Promise<KnowledgeLintResult> {
  const [pages, rawSources, index] = await Promise.all([listKnowledgePages(scope, store), listRawSources(scope, store), store.getText(wikiIndexKey(scope))]);
  const existing = new Set<string>([...pages.map((page) => page.key), ...rawSources.filter(Boolean).map((source) => source!.key), wikiIndexKey(scope), wikiLogKey(scope)]);
  const docs = [...pages.map((page) => ({ key: page.key, markdown: page.markdown })), { key: wikiIndexKey(scope), markdown: index ?? "" }];
  const brokenLinks: { fromKey: string; target: string; resolvedKey: string }[] = [];
  const inbound = new Map<string, number>();

  for (const doc of docs) {
    for (const target of markdownLinks(doc.markdown)) {
      const resolvedKey = resolveWikiLink(scope, doc.key, target);
      inbound.set(resolvedKey, (inbound.get(resolvedKey) ?? 0) + 1);
      if (!existing.has(resolvedKey)) brokenLinks.push({ fromKey: doc.key, target, resolvedKey });
    }
  }

  const indexText = index ?? "";
  const pagesMissingIndexEntries = pages.filter((page) => !indexText.includes(`pages/${page.slug}.md`)).map((page) => page.key);
  const representedSourceIds = new Set(pages.flatMap((page) => page.sourceIds));
  for (const page of pages) {
    for (const link of markdownLinks(page.markdown)) {
      const raw = rawSources.find((source) => source && resolveWikiLink(scope, page.key, link) === source.key);
      if (raw) representedSourceIds.add(raw.metadata.id);
    }
  }
  const rawSourcesNotRepresented = rawSources.filter((source): source is NonNullable<typeof source> => Boolean(source)).filter((source) => !representedSourceIds.has(source.metadata.id)).map((source) => source.key);
  const orphanishPages = pages.filter((page) => (inbound.get(page.key) ?? 0) <= (indexText.includes(`pages/${page.slug}.md`) ? 1 : 0)).map((page) => page.key);
  const recommendations = [
    brokenLinks.length ? `Fix ${brokenLinks.length} broken wiki link(s).` : undefined,
    pagesMissingIndexEntries.length ? `Rebuild wiki/index.md for ${pagesMissingIndexEntries.length} missing page index entr${pagesMissingIndexEntries.length === 1 ? "y" : "ies"}.` : undefined,
    rawSourcesNotRepresented.length ? `Create or update pages for ${rawSourcesNotRepresented.length} raw source(s) not represented by page metadata/links.` : undefined,
    orphanishPages.length ? `Consider linking ${orphanishPages.length} page(s) from a topic page, not only the index.` : undefined,
  ].filter((item): item is string => Boolean(item));

  return { brokenLinks, pagesMissingIndexEntries, rawSourcesNotRepresented, orphanishPages, recommendations };
}
