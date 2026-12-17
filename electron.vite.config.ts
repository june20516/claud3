import react from "@vitejs/plugin-react";
import { defineConfig } from "electron-vite";
import { resolve } from "node:path";

const guiDir = resolve(import.meta.dirname, "src", "gui");

// 개발 서버는 기본값(localhost)만 쓴다. server.host는 지정하지 않는다.
export default defineConfig({
  main: {
    build: {
      rollupOptions: { input: { index: resolve(guiDir, "main", "index.ts") } },
    },
  },
  preload: {
    build: {
      rollupOptions: {
        input: { index: resolve(guiDir, "preload", "index.ts") },
        // sandbox preload는 ESM을 쓸 수 없어 CommonJS로 낸다 (out/preload/index.cjs)
        output: { format: "cjs", entryFileNames: "[name].cjs" },
      },
    },
  },
  renderer: {
    root: resolve(guiDir, "renderer"),
    plugins: [react()],
    build: {
      rollupOptions: { input: { index: resolve(guiDir, "renderer", "index.html") } },
    },
  },
});
