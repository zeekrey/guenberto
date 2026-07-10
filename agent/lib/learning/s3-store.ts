import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListBucketsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

import type { KnowledgeStore, ObjectListEntry } from "./store.js";

const KNOWN_ENDPOINT_REGION_LABELS = new Set(["fsn1", "nbg1", "hel1"]);
// S3-compatible APIs still require a signing region in the AWS SDK. For
// providers that encode the region as the first endpoint label, infer it where
// possible; this fallback is used for non-standard endpoints where the service
// commonly ignores the AWS region value.
const DEFAULT_S3_COMPAT_REGION = "us-east-1";

interface S3Config {
  readonly endpoint: string;
  readonly endpointHost: string;
  readonly region: string;
  readonly bucket: string;
  readonly bucketSource: "env" | "discovered";
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly prefix: string;
}

export interface S3ConfigSummary {
  readonly endpoint: string;
  readonly endpointHost: string;
  readonly region: string;
  readonly bucket: string;
  readonly bucketSource: "env" | "discovered";
  readonly prefix: string;
}

let client: S3Client | null = null;
let configPromise: Promise<S3Config> | null = null;

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(`Missing ${name}. Configure S3-compatible knowledge storage in the environment.`);
  }
  return value;
}

function optionalTrimmedEnv(name: string): string | null {
  const value = process.env[name]?.trim();
  return value ? value : null;
}

function normalizeEndpoint(endpoint: string): { endpoint: string; host: string } {
  const trimmed = endpoint.trim();
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;

  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error("Invalid S3_ENDPOINT. Use a host such as fsn1.your-objectstorage.com or a full https:// URL.");
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Invalid S3_ENDPOINT. Only http:// and https:// endpoints are supported.");
  }

  if (!parsed.hostname) {
    throw new Error("Invalid S3_ENDPOINT. Endpoint must include a host.");
  }

  const normalized = parsed.pathname === "/" && !parsed.search && !parsed.hash
    ? `${parsed.protocol}//${parsed.host}`
    : parsed.toString();

  return { endpoint: normalized, host: parsed.hostname.toLowerCase() };
}

function inferRegionFromEndpointHost(host: string): string | null {
  const firstLabel = host.split(".")[0]?.toLowerCase();
  if (firstLabel && KNOWN_ENDPOINT_REGION_LABELS.has(firstLabel)) return firstLabel;
  return null;
}

function normalizePrefix(prefix: string): string {
  return prefix.replace(/^\/+|\/+$/g, "");
}

function createClient(cfg: Pick<S3Config, "endpoint" | "region" | "accessKeyId" | "secretAccessKey">): S3Client {
  return new S3Client({
    endpoint: cfg.endpoint,
    region: cfg.region,
    forcePathStyle: true,
    credentials: {
      accessKeyId: cfg.accessKeyId,
      secretAccessKey: cfg.secretAccessKey,
    },
  });
}

async function discoverSingleBucket(s3: S3Client): Promise<string> {
  let bucketNames: string[];
  try {
    const result = await s3.send(new ListBucketsCommand({}));
    bucketNames = (result.Buckets ?? [])
      .map((bucket) => bucket.Name)
      .filter((name): name is string => typeof name === "string" && name.length > 0);
  } catch (error) {
    const detail = error instanceof Error && error.message ? ` ${error.message}` : "";
    throw new Error(
      `S3_BUCKET is not set and bucket auto-discovery via ListBuckets failed.${detail} Set S3_BUCKET explicitly.`,
    );
  }

  if (bucketNames.length !== 1) {
    throw new Error(
      `S3_BUCKET is not set and bucket auto-discovery found ${bucketNames.length} accessible buckets. Set S3_BUCKET explicitly.`,
    );
  }

  return bucketNames[0];
}

async function resolveConfig(): Promise<S3Config> {
  const { endpoint, host } = normalizeEndpoint(requiredEnv("S3_ENDPOINT"));
  const explicitRegion = optionalTrimmedEnv("S3_REGION");
  const inferredRegion = inferRegionFromEndpointHost(host);
  const region = explicitRegion ?? inferredRegion ?? DEFAULT_S3_COMPAT_REGION;
  const accessKeyId = requiredEnv("S3_ACCESS_KEY_ID");
  const secretAccessKey = requiredEnv("S3_SECRET_ACCESS_KEY");
  const prefix = normalizePrefix(process.env.S3_KNOWLEDGE_PREFIX ?? "");

  const baseConfig = { endpoint, endpointHost: host, region, accessKeyId, secretAccessKey, prefix };
  const explicitBucket = optionalTrimmedEnv("S3_BUCKET");
  if (explicitBucket) {
    return { ...baseConfig, bucket: explicitBucket, bucketSource: "env" };
  }

  const discoveryClient = createClient(baseConfig);
  const bucket = await discoverSingleBucket(discoveryClient);
  client = discoveryClient;
  return { ...baseConfig, bucket, bucketSource: "discovered" };
}

async function loadConfig(): Promise<S3Config> {
  if (configPromise) return configPromise;
  configPromise = resolveConfig().catch((error) => {
    configPromise = null;
    client = null;
    throw error;
  });
  return configPromise;
}

function getClient(cfg: S3Config): S3Client {
  if (client) return client;
  client = createClient(cfg);
  return client;
}

async function normalizeKey(key: string): Promise<string> {
  const cleanKey = key.replace(/^\/+/, "");
  const prefix = (await loadConfig()).prefix;
  return prefix ? `${prefix}/${cleanKey}` : cleanKey;
}

export async function getS3ConfigSummary(): Promise<S3ConfigSummary> {
  const cfg = await loadConfig();
  return {
    endpoint: cfg.endpoint,
    endpointHost: cfg.endpointHost,
    region: cfg.region,
    bucket: cfg.bucket,
    bucketSource: cfg.bucketSource,
    prefix: cfg.prefix,
  };
}

export class S3KnowledgeStore implements KnowledgeStore {
  async getText(key: string): Promise<string | null> {
    const cfg = await loadConfig();
    try {
      const result = await getClient(cfg).send(new GetObjectCommand({ Bucket: cfg.bucket, Key: await normalizeKey(key) }));
      if (!result.Body) return null;
      return await result.Body.transformToString("utf-8");
    } catch (error) {
      if (typeof error === "object" && error !== null && "name" in error) {
        const name = String((error as { name?: unknown }).name);
        if (name === "NoSuchKey" || name === "NotFound") return null;
      }
      throw error;
    }
  }

  async putText(key: string, body: string, contentType = "text/markdown; charset=utf-8"): Promise<void> {
    const cfg = await loadConfig();
    await getClient(cfg).send(
      new PutObjectCommand({
        Bucket: cfg.bucket,
        Key: await normalizeKey(key),
        Body: body,
        ContentType: contentType,
      }),
    );
  }

  async deleteText(key: string): Promise<void> {
    const cfg = await loadConfig();
    await getClient(cfg).send(new DeleteObjectCommand({ Bucket: cfg.bucket, Key: await normalizeKey(key) }));
  }

  async list(prefix: string, limit = 100): Promise<ObjectListEntry[]> {
    return this.listPaged(prefix, limit);
  }

  async listAll(prefix: string): Promise<ObjectListEntry[]> {
    return this.listPaged(prefix);
  }

  private async listPaged(prefix: string, limit?: number): Promise<ObjectListEntry[]> {
    const cfg = await loadConfig();
    const fullPrefix = await normalizeKey(prefix);
    const entries: ObjectListEntry[] = [];
    let continuationToken: string | undefined;

    do {
      const remaining = limit === undefined ? 1000 : Math.max(limit - entries.length, 1);
      const result = await getClient(cfg).send(
        new ListObjectsV2Command({
          Bucket: cfg.bucket,
          Prefix: fullPrefix,
          ContinuationToken: continuationToken,
          MaxKeys: Math.min(remaining, 1000),
        }),
      );

      for (const object of result.Contents ?? []) {
        if (!object.Key) continue;
        const key = cfg.prefix && object.Key.startsWith(`${cfg.prefix}/`)
          ? object.Key.slice(cfg.prefix.length + 1)
          : object.Key;
        entries.push({ key, lastModified: object.LastModified, size: object.Size });
        if (limit !== undefined && entries.length >= limit) return entries;
      }
      continuationToken = result.NextContinuationToken;
    } while (continuationToken);

    return entries;
  }
}

export const knowledgeStore = new S3KnowledgeStore();
