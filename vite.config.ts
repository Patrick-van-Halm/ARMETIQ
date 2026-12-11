import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { "@": "/src" } },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (/\/node_modules\/(?:react|react-dom|scheduler)\//.test(id))
            return "react-runtime";
          return undefined;
        },
      },
    },
  },
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    // Parallel testers set ARMETIQ_DEV_PORT; Tauri's devUrl must match.
    port: Number(loadEnv(mode, ".", "ARMETIQ_").ARMETIQ_DEV_PORT) || 1420,
    strictPort: true,
  },
}));
