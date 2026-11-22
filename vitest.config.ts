import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["server/src/tests/**/*.vitest.test.ts", "client/src/**/*.vitest.test.ts"],
    environment: "node",
  },
});
