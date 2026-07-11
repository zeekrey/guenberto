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

const temp = await mkdtemp(join(process.cwd(), ".tmp-memory-smoke-"));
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
      "agent/lib/learning/memory.ts",
    ],
    { maxBuffer: 1024 * 1024 },
  );

  const { archiveMemoryCard, getMemoryCard, listMemoryCards, readMemoryIndex, saveMemoryCard, searchMemoryCards } = await import(
    `file://${join(temp, "memory.js")}`
  );

  const scope = { userScope: `memory-smoke-${Date.now()}`, principalId: "smoke", principalType: "user", authenticator: "smoke" };
  const store = new MemoryStore();

  const saved = await saveMemoryCard(
    scope,
    {
      title: "Smoke memory",
      content: "The memory smoke helper writes to the fixed memory prefix.",
      tags: ["smoke", "memory"],
      source: "smoke-test",
    },
    undefined,
    store,
  );

  const keys = [...store.objects.keys()].sort();
  assert(keys.some((key) => key === `memory/cards/${saved.id}.md`), "memory card was not written below memory/cards/");
  assert(keys.includes("memory/index.md"), "memory index was not written to memory/index.md");
  assert(keys.includes("memory/log.md"), "memory log was not written to memory/log.md");
  assert(keys.every((key) => !key.startsWith("users/")), "memory helper wrote a legacy users/ key");

  const listed = await listMemoryCards(scope, { limit: 10 }, store);
  assert(listed.length === 1 && listed[0].id === saved.id, "saved memory was not listed from memory/cards/");

  const read = await getMemoryCard(scope, saved.id, store);
  assert(read?.title === saved.title, "saved memory was not read from memory/cards/");

  const search = await searchMemoryCards(scope, "fixed prefix", { limit: 5 }, store);
  assert(search.some((result) => result.memory.id === saved.id), "saved memory was not found by search");

  const index = await readMemoryIndex(scope, store);
  assert(index.includes(saved.id), "memory/index.md does not include the saved memory");

  await archiveMemoryCard(scope, saved.id, store);
  const active = await listMemoryCards(scope, { limit: 10 }, store);
  assert(active.length === 0, "archived memory still appears in active list");

  console.log("Memory helper smoke test passed", { keys });
} finally {
  await rm(temp, { recursive: true, force: true });
}
