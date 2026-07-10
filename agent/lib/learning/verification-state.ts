import { randomUUID } from "node:crypto";

import { defineState } from "eve/context";

import type { MemoryCandidate, VerificationAction, VerifiedMemoryCandidate } from "./types.js";

interface VerificationState {
  readonly byId: Record<string, VerifiedMemoryCandidate>;
}

const verifiedMemoryCandidates = defineState<VerificationState>("guenberto.learning.verified-memory-candidates", () => ({
  byId: {},
}));

function expiryIso(minutes = 30): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function prune(state: VerificationState): VerificationState {
  const now = new Date().toISOString();
  return {
    byId: Object.fromEntries(Object.entries(state.byId).filter(([, value]) => value.expiresAt > now)),
  };
}

export function rememberVerifiedCandidate(input: {
  readonly action: VerificationAction;
  readonly scope: string;
  readonly candidate?: MemoryCandidate;
  readonly memoryId?: string;
  readonly relatedMemoryIds: readonly string[];
}): VerifiedMemoryCandidate {
  const verified: VerifiedMemoryCandidate = {
    verificationId: randomUUID(),
    action: input.action,
    scope: input.scope,
    candidate: input.candidate,
    memoryId: input.memoryId,
    relatedMemoryIds: input.relatedMemoryIds,
    createdAt: new Date().toISOString(),
    expiresAt: expiryIso(),
  };

  verifiedMemoryCandidates.update((state) => ({
    byId: { ...prune(state).byId, [verified.verificationId]: verified },
  }));

  return verified;
}

export function getVerifiedCandidate(verificationId: string, expected: { action: VerificationAction; scope: string }): VerifiedMemoryCandidate {
  const state = prune(verifiedMemoryCandidates.get());
  const verified = state.byId[verificationId];

  if (!verified) {
    throw new Error("Die Memory-Verifizierung ist unbekannt oder abgelaufen. Bitte zuerst erneut verify_memory_candidate nutzen.");
  }
  if (verified.action !== expected.action) {
    throw new Error("Die Memory-Verifizierung passt nicht zur angeforderten Aktion.");
  }
  if (verified.scope !== expected.scope) {
    throw new Error("Die Memory-Verifizierung passt nicht zum aktuellen Benutzerkontext.");
  }

  return verified;
}

export function consumeVerifiedCandidate(verificationId: string, expected: { action: VerificationAction; scope: string }): VerifiedMemoryCandidate {
  const verified = getVerifiedCandidate(verificationId, expected);

  verifiedMemoryCandidates.update((current) => {
    const next = { ...prune(current).byId };
    delete next[verificationId];
    return { byId: next };
  });

  return verified;
}
