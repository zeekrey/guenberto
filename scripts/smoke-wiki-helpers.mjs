#!/usr/bin/env node
import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

class MemoryStore {
  objects = new Map();

  async getText(key) {
    return this.objects.get(key) ?? null;
  }

  async putText(key, body) {
    this.objects.set(key, body);
  }

  async deleteText(key) {
    this.objects.delete(key);
  }

  async list(prefix, limit = 100) {
    return (await this.listAll(prefix)).slice(0, limit);
  }

  async listAll(prefix) {
    return [...this.objects.keys()]
      .filter((key) => key.startsWith(prefix))
      .sort()
      .map((key) => ({ key, size: Buffer.byteLength(this.objects.get(key), "utf8") }));
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const temp = await mkdtemp(join(process.cwd(), ".tmp-wiki-smoke-"));
try {
  await execFileAsync(
    "./node_modules/.bin/tsc",
    [
      "--ignoreConfig",
      "--target", "ES2022",
      "--module", "NodeNext",
      "--moduleResolution", "NodeNext",
      "--types", "node",
      "--strict",
      "--esModuleInterop",
      "--skipLibCheck",
      "--noEmit", "false",
      "--outDir", temp,
      "agent/lib/learning/store.ts",
      "agent/lib/learning/types.ts",
      "agent/lib/learning/s3-store.ts",
      "agent/lib/learning/wiki.ts",
    ],
    { maxBuffer: 1024 * 1024 },
  );

  const { ingestKnowledgeSource, lintKnowledgeBase, planKnowledgeIngest, planKnowledgePageUpdate, readKnowledgePage, searchKnowledge, updateKnowledgePage } = await import(
    `file://${join(temp, "wiki.js")}`
  );

  const scope = { userScope: `wiki-smoke-${Date.now()}`, principalId: "smoke", principalType: "user", authenticator: "smoke" };
  const store = new MemoryStore();

  const ingestInput = {
    title: "Smoke Knowledge Source",
    sourceType: "text",
    content: "Alpha beta project note. Remember that wiki smoke tests should stay compact.",
    tags: ["Smoke", "Wiki"],
    proposedPageSlug: "smoke-source",
    topic: "Smoke Topic",
  };
  const ingestPlan = await planKnowledgeIngest(scope, ingestInput, undefined, store);
  const ingest = await ingestKnowledgeSource(scope, { ...ingestInput, plan: ingestPlan }, store);

  assert(ingest.changedFiles.some((file) => file.key.endsWith("wiki/index.md")), "index was not updated");
  assert(ingest.changedFiles.some((file) => file.key.endsWith("wiki/log.md")), "log was not updated");
  assert(await readKnowledgePage(scope, "smoke-source", store), "source page missing");

  const updateInput = {
    pageSlug: "manual-smoke",
    title: "Manual Smoke Page",
    content: "Manual gamma content that links to [source](smoke-source.md).",
    reason: "smoke test",
    tags: ["manual"],
  };
  const updatePlan = await planKnowledgePageUpdate(scope, updateInput, undefined, store);
  const update = await updateKnowledgePage(scope, { ...updateInput, plan: updatePlan }, store);
  assert(update.page.slug === "manual-smoke", "manual page slug mismatch");

  const search = await searchKnowledge(scope, "gamma alpha", { limit: 5 }, store);
  assert(search.length >= 2, "expected search hits across pages/raw sources");
  assert(search.every((hit) => hit.excerpt.length <= 950), "search excerpt was not bounded");

  const lint = await lintKnowledgeBase(scope, store);
  assert(lint.brokenLinks.length === 0, `unexpected broken links: ${JSON.stringify(lint.brokenLinks)}`);
  assert(lint.pagesMissingIndexEntries.length === 0, "index missing page entries");

  console.log("Wiki helper smoke test passed", {
    changedFileCount: ingest.changedFiles.length + update.changedFiles.length,
    searchHits: search.length,
    recommendations: lint.recommendations.length,
  });
} finally {
  await rm(temp, { recursive: true, force: true });
}
