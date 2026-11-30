import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
    proxy: {
      "/api": "http://localhost:8000"
    }
  },
  build: {
    rollupOptions: { input: { app: "index.html", colony: "colony.html", board: "board.html" } },
    outDir: "dist",
    emptyOutDir: true
  }
});
