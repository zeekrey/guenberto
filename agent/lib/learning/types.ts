export interface MemoryScope {
  /** Safe storage identifier derived only from eve session auth. */
  readonly userScope: string;
  readonly principalId?: string;
  readonly principalType?: string;
  readonly authenticator?: string;
}

export type MemoryStatus = "active" | "archived";

export interface MemoryCandidate {
  readonly title: string;
  readonly content: string;
  readonly tags?: readonly string[];
  readonly source?: string;
  /** Optional search hint used during verification only. */
  readonly relatedQuery?: string;
}

export interface MemoryRecord extends MemoryCandidate {
  readonly id: string;
  readonly status: MemoryStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt?: string;
}

export interface MemorySearchResult {
  readonly memory: MemoryRecord;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}

export type VerificationAction = "save" | "delete";

export interface VerifiedMemoryCandidate {
  readonly verificationId: string;
  readonly action: VerificationAction;
  readonly scope: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly candidate?: MemoryCandidate;
  readonly memoryId?: string;
  readonly relatedMemoryIds: readonly string[];
}

export interface MemoryListOptions {
  readonly limit?: number;
  readonly includeArchived?: boolean;
}

export interface MemorySearchOptions extends MemoryListOptions {
  readonly query: string;
}

export type TodoStatus = "open" | "in_progress" | "blocked" | "done";

export type TodoPriority = "low" | "normal" | "high" | "urgent";

export interface TodoCandidate {
  readonly title: string;
  readonly notes?: string;
  readonly tags?: readonly string[];
  readonly dueDate?: string;
  readonly project?: string;
  readonly source?: string;
  readonly status?: TodoStatus;
  readonly priority?: TodoPriority;
}

export interface TodoRecord extends TodoCandidate {
  readonly id: string;
  readonly title: string;
  readonly notes: string;
  readonly tags: readonly string[];
  readonly status: TodoStatus;
  readonly priority: TodoPriority;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly completedAt?: string;
  readonly contentSha256: string;
}

export interface TodoUpdatePatch {
  readonly title?: string;
  readonly notes?: string;
  readonly tags?: readonly string[];
  readonly dueDate?: string | null;
  readonly project?: string | null;
  readonly source?: string | null;
  readonly status?: TodoStatus;
  readonly priority?: TodoPriority;
}

export interface TodoListOptions {
  readonly limit?: number;
  readonly statuses?: readonly TodoStatus[];
  readonly tag?: string;
  readonly project?: string;
  readonly includeDone?: boolean;
}

export interface TodoSearchResult {
  readonly todo: TodoRecord;
  readonly score: number;
  readonly matchedTerms: readonly string[];
}
