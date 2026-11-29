import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const apiPort = Number(process.env.MYLLAMA_PORT) || 7331;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  // extensions (../../extensions) import these too: one copy each
  resolve: { dedupe: ["react", "react-dom", "@tanstack/react-query"] },
  server: {
    host: "127.0.0.1",
    port: Number(process.env.MYLLAMA_WEB_PORT) || 5173,
    strictPort: true,
    proxy: { "/api": { target: `http://127.0.0.1:${apiPort}`, changeOrigin: false } },
  },
  build: { chunkSizeWarningLimit: 4000 },
});
