import { createHash } from "node:crypto";

import type { MemoryScope } from "./types.js";

const PERSONAL_FALLBACK_SCOPE = "personal-christian";

interface PrincipalLike {
  readonly authenticator?: unknown;
  readonly principalId?: unknown;
  readonly principalType?: unknown;
}

interface MemoryScopeContext {
  readonly session: {
    readonly auth: {
      readonly current?: PrincipalLike | null;
      readonly initiator?: PrincipalLike | null;
    };
  };
}

function slugifyScope(value: string): string {
  const slug = value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 72);
  const hash = createHash("sha256").update(value).digest("hex").slice(0, 16);

  return `${slug || "user"}-${hash}`;
}

function principalScope(principal: PrincipalLike | null | undefined): MemoryScope | null {
  if (!principal || typeof principal.principalId !== "string" || principal.principalId.length === 0) {
    return null;
  }

  const authenticator = typeof principal.authenticator === "string" ? principal.authenticator : "auth";
  const principalType = typeof principal.principalType === "string" ? principal.principalType : undefined;
  if (principalType !== "user") return null;

  const raw = JSON.stringify({ authenticator, principalType, principalId: principal.principalId });

  return {
    userScope: slugifyScope(raw),
    principalId: principal.principalId,
    principalType,
    authenticator,
  };
}

/**
 * Derive the storage scope from trusted eve session auth only.
 * Never take a scope, user id, or tenant id from model/tool input.
 */
export function deriveMemoryScope(ctx: MemoryScopeContext): MemoryScope {
  const scope = principalScope(ctx.session.auth.current);
  if (scope) return scope;

  if (process.env.ALLOW_PERSONAL_MEMORY_FALLBACK === "true" && process.env.NODE_ENV !== "production" && process.env.VERCEL !== "1") {
    return { userScope: PERSONAL_FALLBACK_SCOPE, principalId: "christian", principalType: "user", authenticator: "personal" } satisfies MemoryScope;
  }

  throw new Error("Long-term memory requires an authenticated user context.");
}

export function assertSameScope(actual: MemoryScope, expectedScope: string): void {
  if (actual.userScope !== expectedScope) {
    throw new Error("Die geprüfte Erinnerung gehört nicht zum aktuellen Benutzerkontext.");
  }
}
