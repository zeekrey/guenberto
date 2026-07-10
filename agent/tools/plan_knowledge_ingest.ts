import { defineTool } from "eve/tools";
import { z } from "zod";

import { planKnowledgeIngest } from "../lib/learning/wiki.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";

const sourceTypeSchema = z.enum(["url", "text", "conversation", "file"]);

export default defineTool({
  description:
    "Read-only: plan an S3-backed wiki knowledge-source ingest for the current authenticated user. Returns deterministic source id, sanitized slugs/keys, content hash, and exact planned write keys for approval; does not write.",
  inputSchema: z.object({
    operationId: z.string().min(1).max(120).optional().describe("Optional caller-supplied idempotency key. If omitted, one is derived from the sanitized input."),
    title: z.string().min(1).max(200),
    sourceType: sourceTypeSchema,
    uri: z.string().max(2_000).optional(),
    content: z.string().max(80_000).optional(),
    tags: z.array(z.string().min(1).max(50)).max(16).optional(),
    proposedPageSlug: z.string().min(1).max(120).optional(),
    topic: z.string().min(1).max(160).optional(),
  }),
  async execute(input, ctx) {
    const scope = deriveMemoryScope(ctx);
    const { operationId, ...sourceInput } = input;
    const plan = await planKnowledgeIngest(scope, sourceInput, operationId);
    return { scope: scope.userScope, plan };
  },
});
