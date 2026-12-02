import react from "@vitejs/plugin-react";
// vitest/config extends Vite's UserConfig with the `test` block.
import { defineConfig } from "vitest/config";

// Relative base and relative API paths: the build mounts under any URL prefix
// without rewrite rules (the router is hash based).
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
    target: "es2022",
  },
  server: {
    port: 5173,
    strictPort: false,
    proxy: {
      // The development backend (scripts/dev.sh) serves the API on 8080.
      // The key is a path prefix, so it must keep the leading slash.
      "/api": {
        target: "http://127.0.0.1:8080",
        changeOrigin: false,
      },
    },
  },
  test: {
    include: ["tests/unit/**/*.test.{ts,tsx}"],
    environment: "node",
  },
});
