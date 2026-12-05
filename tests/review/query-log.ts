import { db } from "../../src/db/index.ts";

// Review-only SQL statement logger for the in-memory PGlite db: wraps the
// PGlite client's query() so every statement drizzle sends is recorded.

type Client = { query: (...args: unknown[]) => Promise<unknown> };
const client = (db as unknown as { session: { client: Client } }).session.client;
const original = client.query.bind(client);
export const statements: string[] = [];
let recording = false;

client.query = async (...args: unknown[]) => {
  if (recording) statements.push(String(args[0]));
  return original(...args);
};

export async function recordStatements<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; sql: string[] }> {
  statements.length = 0;
  recording = true;
  try {
    const result = await fn();
    return { result, sql: [...statements] };
  } finally {
    recording = false;
  }
}

export function startRecording() {
  statements.length = 0;
  recording = true;
}
export function stopRecording(): string[] {
  recording = false;
  return [...statements];
}
