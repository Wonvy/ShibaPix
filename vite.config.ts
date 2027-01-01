import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 1421,
    strictPort: true,
    watch: {
      // Prevent Vite's file watcher from scanning Rust build artifacts and huge target/ directories.
      ignored: ["**/target/**", "**/src-tauri/**", "**/crates/**", "**/dist/**"],
    },
  },
  clearScreen: false,
  build: {
    target: ["es2022", "safari15"],
    sourcemap: false,
  },
});
