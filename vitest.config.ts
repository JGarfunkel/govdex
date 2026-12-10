import { defineConfig } from "vitest/config";

// Plain Node environment, no DOM. Unit tests mock Firebase and the pool;
// apps/api/**/*.integration.test.ts talk to the local Postgres and skip
// themselves when DATABASE_URL isn't a localhost database.
export default defineConfig({
  test: {
    include: ["ingestion/**/*.test.ts", "apps/api/**/*.test.ts"],
    passWithNoTests: true,
  },
});
