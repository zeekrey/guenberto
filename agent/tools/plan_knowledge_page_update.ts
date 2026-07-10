import { defineTool } from "eve/tools";
import { z } from "zod";

import { planKnowledgePageUpdate } from "../lib/learning/wiki.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";

export default defineTool({
  description:
    "Read-only: plan a wiki page create/replace for the current authenticated user. Returns sanitized slug/key, content hash, and exact planned write keys for approval; does not write.",
  inputSchema: z.object({
    operationId: z.string().min(1).max(120).optional().describe("Optional caller-supplied idempotency key. If omitted, one is derived from the sanitized input."),
    pageSlug: z.string().min(1).max(120),
    title: z.string().min(1).max(200),
    content: z.string().min(1).max(40_000),
    reason: z.string().min(1).max(500),
    tags: z.array(z.string().min(1).max(50)).max(16).optional(),
  }),
  async execute(input, ctx) {
    const scope = deriveMemoryScope(ctx);
    const { operationId, ...pageInput } = input;
    const plan = await planKnowledgePageUpdate(scope, pageInput, operationId);
    return { scope: scope.userScope, plan };
  },
});
