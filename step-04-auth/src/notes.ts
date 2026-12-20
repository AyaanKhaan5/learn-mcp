import type { Identity } from "./identity";

export const CATEGORIES = ["sales_call", "follow_up", "pricing", "support", "general"] as const;

export interface Note {
  id: string;
  title: string;
  body: string;
  customer?: string;
  category: (typeof CATEGORIES)[number];
  tags: string[];
  createdAt: string;
}

// The only place keys are built: company and owner always come from the identity.
const prefix = ({ orgId, userId }: Identity) => `org:${orgId}:user:${userId}:note:`;

export async function createNote(kv: KVNamespace, who: Identity, input: Omit<Note, "id" | "createdAt">) {
  const note: Note = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
  await kv.put(prefix(who) + note.id, JSON.stringify(note));
  return note;
}

export const getNote = (kv: KVNamespace, who: Identity, id: string) => kv.get<Note>(prefix(who) + id, "json");

export async function deleteNote(kv: KVNamespace, who: Identity, id: string): Promise<boolean> {
  if (!(await getNote(kv, who, id))) return false;
  await kv.delete(prefix(who) + id);
  return true;
}

export async function allNotes(kv: KVNamespace, who: Identity): Promise<Note[]> {
  const names: string[] = [];
  let cursor: string | undefined;
  do {
    const page = await kv.list({ prefix: prefix(who), cursor });
    names.push(...page.keys.map((k) => k.name));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);

  const notes: Note[] = [];
  for (let i = 0; i < names.length; i += 100) {
    const batch = await kv.get<Note>(names.slice(i, i + 100), "json"); // bulk read: 100 keys max
    for (const note of batch.values()) if (note) notes.push(note);
  }
  return notes;
}
