export interface ObjectListEntry {
  readonly key: string;
  readonly lastModified?: Date;
  readonly size?: number;
}

export interface KnowledgeStore {
  getText(key: string): Promise<string | null>;
  putText(key: string, body: string, contentType?: string): Promise<void>;
  deleteText(key: string): Promise<void>;
  list(prefix: string, limit?: number): Promise<ObjectListEntry[]>;
  listAll(prefix: string): Promise<ObjectListEntry[]>;
}
