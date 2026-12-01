import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      "/process": "http://localhost:3000",
      "/me": "http://localhost:3000",
      "/episodes": "http://localhost:3000",
      "/search": "http://localhost:3000",
    },
  },
});
