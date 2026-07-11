import { defineTool } from "eve/tools";
import { always } from "eve/tools/approval";
import { z } from "zod";

import { deleteTodo } from "../lib/learning/todos.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";

export default defineTool({
  description:
    "Hard-delete one S3-backed markdown todo for the current authenticated user. Use only after reading the todo, summarizing the deletion, and getting user confirmation. Requires expectedTitle as a final guard. The user scope is derived from session auth, never from input.",
  inputSchema: z.object({
    todoId: z.string().uuid(),
    expectedTitle: z.string().min(1).max(160).describe("Exact current title of the todo to delete."),
  }),
  approval: always(),
  async execute({ todoId, expectedTitle }, ctx) {
    const scope = deriveMemoryScope(ctx);
    const todo = await deleteTodo(scope, todoId, expectedTitle);
    return {
      summary: `Todo gelöscht: „${todo.title}“.`,
      deletedTodo: todo,
      userMessageGerman: `Todo gelöscht: „${todo.title}“.`,
    };
  },
  toModelOutput(output) {
    return {
      type: "json",
      value: { summary: output.summary, deletedTodo: output.deletedTodo, userMessageGerman: output.userMessageGerman },
    };
  },
});
