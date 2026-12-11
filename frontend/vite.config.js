import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Vite configuration: proxies /api requests to FastAPI on port 8000 during development
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
      },
    },
  },
});
