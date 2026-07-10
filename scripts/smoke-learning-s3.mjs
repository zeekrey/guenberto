#!/usr/bin/env node
import { randomUUID } from "node:crypto";

import { getS3ConfigSummary, knowledgeStore } from "../agent/lib/learning/s3-store.ts";

function messageFrom(error) {
  return error instanceof Error ? error.message : String(error);
}

const key = `smoke/${new Date().toISOString().replace(/[:.]/g, "-")}-${randomUUID()}.txt`;
const body = `guenberto S3-compatible smoke test\nkey=${key}\ncreatedAt=${new Date().toISOString()}\n`;
let wroteObject = false;

try {
  const config = await getS3ConfigSummary();
  console.log("S3-compatible smoke config", {
    endpointHost: config.endpointHost,
    region: config.region,
    bucket: config.bucket,
    bucketSource: config.bucketSource,
    prefix: config.prefix || "(none)",
  });

  await knowledgeStore.putText(key, body, "text/plain; charset=utf-8");
  wroteObject = true;

  const readBack = await knowledgeStore.getText(key);
  if (readBack !== body) {
    throw new Error("Roundtrip read did not match the object that was written.");
  }

  const listed = await knowledgeStore.list("smoke/", 100);
  if (!listed.some((entry) => entry.key === key)) {
    throw new Error("Smoke object was not returned by list().");
  }

  await knowledgeStore.deleteText(key);
  wroteObject = false;

  const afterDelete = await knowledgeStore.getText(key);
  if (afterDelete !== null) {
    throw new Error("Smoke object still exists after deleteText().");
  }

  console.log("S3-compatible smoke test passed", { key, cleanedUp: true });
} catch (error) {
  console.error("S3-compatible smoke test failed:", messageFrom(error));
  process.exitCode = 1;
} finally {
  if (wroteObject) {
    try {
      await knowledgeStore.deleteText(key);
      console.log("Cleaned up smoke object after failure", { key });
    } catch (cleanupError) {
      console.error("Failed to clean up smoke object after failure:", messageFrom(cleanupError));
    }
  }
}
