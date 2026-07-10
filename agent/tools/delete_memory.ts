import { defineTool } from "eve/tools";
import { z } from "zod";

import { archiveMemoryCard, getMemoryCard } from "../lib/learning/memory.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";
import { consumeVerifiedCandidate, getVerifiedCandidate } from "../lib/learning/verification-state.js";

export default defineTool({
  description:
    "Soft-delete/archive exactly one long-term memory card for the current user after verify_memory_candidate returned a matching verificationId. Use only after the user explicitly asked to delete/forget/archive this memory or otherwise clearly confirmed it.",
  inputSchema: z.object({
    verificationId: z.string().uuid().describe("Verification id returned by verify_memory_candidate for action=delete."),
    memoryId: z.string().uuid().describe("The exact active memory id that will be archived if approved."),
    title: z.string().min(1).max(160).describe("The current title of the memory that will be archived, for approval visibility."),
  }),
  async execute({ verificationId, memoryId, title }, ctx) {
    const scope = deriveMemoryScope(ctx);
    const verified = getVerifiedCandidate(verificationId, { action: "delete", scope: scope.userScope });
    if (!verified.memoryId) {
      throw new Error("Die geprüfte Erinnerung fehlt. Bitte erneut verifizieren.");
    }
    if (memoryId !== verified.memoryId) {
      throw new Error("Die freizugebende Ziel-Erinnerung stimmt nicht mit der Verifizierung überein. Bitte erneut verifizieren.");
    }
    const existing = await getMemoryCard(scope, memoryId);
    if (!existing || existing.title.trim() !== title.trim()) {
      throw new Error("Der freizugebende Erinnerungstitel stimmt nicht mit dem aktuellen Speicherstand überein. Bitte erneut verifizieren.");
    }
    consumeVerifiedCandidate(verificationId, { action: "delete", scope: scope.userScope });

    const memory = await archiveMemoryCard(scope, memoryId);
    const summary = `Erinnerung archiviert: „${memory.title}“.`;

    return {
      summary,
      memory,
      userMessageGerman: `${summary} Ich werde sie künftig nicht mehr als aktive Erinnerung verwenden.`,
    };
  },
  toModelOutput(output) {
    return { type: "json", value: { summary: output.summary, memory: output.memory, userMessageGerman: output.userMessageGerman } };
  },
});
