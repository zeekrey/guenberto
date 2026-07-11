import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

import { updateTodo } from "../lib/learning/todos.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";

const todoStatusSchema = z.enum(["open", "in_progress", "blocked", "done"]);
const todoPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);

const patchSchema = z
  .object({
    title: z.string().min(1).max(160).optional(),
    notes: z.string().max(16_000).optional(),
    tags: z.array(z.string().min(1).max(40)).max(12).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional().describe("YYYY-MM-DD, or null to clear."),
    project: z.string().max(120).nullable().optional().describe("Single-line project/list name, or null to clear."),
    source: z.string().max(120).nullable().optional().describe("Single-line source hint, or null to clear."),
    status: todoStatusSchema.optional(),
    priority: todoPrioritySchema.optional(),
  })
  .refine((patch) => Object.keys(patch).length > 0, "Patch must include at least one field.");

export default defineTool({
  description:
    "Update one S3-backed markdown todo for the current authenticated user. Use only after reading the todo, summarizing the intended change, and getting user confirmation. Marking done sets completedAt; reopening clears completedAt. The user scope is derived from session auth, never from input.",
  inputSchema: z.object({
    todoId: z.string().uuid(),
    patch: patchSchema,
    expectedUpdatedAt: z.string().optional().describe("Optional optimistic concurrency guard copied from the last read."),
    expectedContentSha256: z.string().regex(/^[a-f0-9]{64}$/i).optional().describe("Optional optimistic concurrency guard copied from the last read."),
  }),
  approval: always(),
  async execute({ todoId, patch, expectedUpdatedAt, expectedContentSha256 }, ctx) {
    const scope = deriveMemoryScope(ctx);
    const todo = await updateTodo(scope, todoId, patch, { expectedUpdatedAt, expectedContentSha256 });
    return {
      summary: `Todo aktualisiert: „${todo.title}“.`,
      todo,
      userMessageGerman: `Todo aktualisiert: „${todo.title}“.`,
    };
  },
  toModelOutput(output) {
    return { type: "json", value: { summary: output.summary, todo: output.todo, userMessageGerman: output.userMessageGerman } };
  },
});
