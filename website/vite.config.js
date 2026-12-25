import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  // Prerendered pages, no SPA fallback: `vite preview` answers 404 for a missing page.
  appType: "mpa",
  plugins: [react()],
  build: {
    emptyOutDir: true,
    manifest: true,
    outDir: "dist",
    rollupOptions: {
      input: "src/entry-client.jsx",
    },
  },
});
