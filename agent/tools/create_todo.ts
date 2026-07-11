import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

import { createTodo } from "../lib/learning/todos.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";

const todoStatusSchema = z.enum(["open", "in_progress", "blocked", "done"]);
const todoPrioritySchema = z.enum(["low", "normal", "high", "urgent"]);

export default defineTool({
  description:
    "Create one S3-backed markdown todo for the current authenticated user. Use only after summarizing the intended todo and getting user confirmation. The user scope is derived from session auth, never from input.",
  inputSchema: z.object({
    title: z.string().min(1).max(160),
    notes: z.string().max(16_000).optional(),
    tags: z.array(z.string().min(1).max(40)).max(12).optional(),
    dueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe("Optional due date as real YYYY-MM-DD."),
    project: z.string().max(120).optional().describe("Optional single-line project/list name."),
    source: z.string().max(120).optional().describe("Optional single-line source hint."),
    status: todoStatusSchema.default("open"),
    priority: todoPrioritySchema.default("normal"),
  }),
  approval: always(),
  async execute(input, ctx) {
    const scope = deriveMemoryScope(ctx);
    const todo = await createTodo(scope, input);
    return {
      summary: `Todo erstellt: „${todo.title}“.`,
      todo,
      userMessageGerman: `Todo erstellt: „${todo.title}“.`,
    };
  },
  toModelOutput(output) {
    return { type: "json", value: { summary: output.summary, todo: output.todo, userMessageGerman: output.userMessageGerman } };
  },
});
