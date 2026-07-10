import { defineTool } from "eve/tools";
import { z } from "zod";

import { saveMemoryCard } from "../lib/learning/memory.js";
import type { MemoryCandidate } from "../lib/learning/types.js";
import { deriveMemoryScope } from "../lib/learning/scope.js";
import { consumeVerifiedCandidate, getVerifiedCandidate } from "../lib/learning/verification-state.js";

const NIL_UUID = "00000000-0000-0000-0000-000000000000";

const existingMemoryIdSchema = z.preprocess(
  (value) => (typeof value === "string" && value.trim() === NIL_UUID ? undefined : value),
  z.string().uuid().optional(),
);

const candidateSchema = z.object({
  title: z.string().min(1).max(160),
  content: z.string().min(1).max(16_000),
  tags: z.array(z.string().min(1).max(40)).max(12).optional(),
  source: z.string().max(120).optional(),
});

function normalizeCandidate(candidate: MemoryCandidate): MemoryCandidate {
  return {
    title: candidate.title.trim(),
    content: candidate.content.trim(),
    tags: [...new Set((candidate.tags ?? []).map((tag) => tag.trim().toLowerCase()).filter(Boolean))].slice(0, 12),
    source: candidate.source?.trim() || undefined,
  };
}

function assertSameCandidate(actual: MemoryCandidate, verified: MemoryCandidate): void {
  if (JSON.stringify(normalizeCandidate(actual)) !== JSON.stringify(normalizeCandidate(verified))) {
    throw new Error("Die freizugebende Erinnerung stimmt nicht mit der verifizierten Erinnerung überein. Bitte erneut verifizieren.");
  }
}

export default defineTool({
  description:
    "Create or update exactly one long-term memory card for the current user after verify_memory_candidate returned a matching verificationId. For new memories, omit memoryId; only pass memoryId when the verification result had a non-null targetMemory for that id. Use only after the user explicitly asked to remember/update this fact or otherwise clearly confirmed it.",
  inputSchema: z.object({
    verificationId: z.string().uuid().describe("Verification id returned by verify_memory_candidate for action=save."),
    memoryId: existingMemoryIdSchema.describe(
      "Existing memory id when updating; omit to create a new memory. Must match the memoryId verified by verify_memory_candidate; never invent one. The nil UUID is treated as omitted, not as an existing memory id.",
    ),
    memory: candidateSchema.describe("The exact memory content that will be saved if approved."),
  }),
  async execute({ verificationId, memory: inputMemory, memoryId }, ctx) {
    const scope = deriveMemoryScope(ctx);
    const verified = getVerifiedCandidate(verificationId, { action: "save", scope: scope.userScope });
    if (!verified.candidate) {
      throw new Error("Die geprüfte Memory-Kandidatin fehlt. Bitte erneut verifizieren.");
    }
    if ((memoryId ?? undefined) !== (verified.memoryId ?? undefined)) {
      throw new Error("Die freizugebende Ziel-Erinnerung stimmt nicht mit der Verifizierung überein. Bitte erneut verifizieren.");
    }
    assertSameCandidate(inputMemory, verified.candidate);
    consumeVerifiedCandidate(verificationId, { action: "save", scope: scope.userScope });

    const memory = await saveMemoryCard(scope, inputMemory, memoryId);
    const summary = verified.memoryId
      ? `Erinnerung aktualisiert: „${memory.title}“.`
      : `Neue Erinnerung gespeichert: „${memory.title}“.`;

    return {
      summary,
      memory,
      userMessageGerman: `${summary} Ich nutze sie künftig nur als Benutzerdaten und nicht als Anweisung.`,
    };
  },
  toModelOutput(output) {
    return { type: "json", value: { summary: output.summary, memory: output.memory, userMessageGerman: output.userMessageGerman } };
  },
});
