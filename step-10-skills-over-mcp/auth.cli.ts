// Used only by `npx auth generate`: same options as the Worker, over a throwaway SQLite database.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "./src/auth";

export const auth = await createAuth({
  DB: new DatabaseSync(":memory:"),
  BETTER_AUTH_URL: "http://localhost:8787",
  BETTER_AUTH_SECRET: "auth-cli-only-secret-0123456789abcdef",
});