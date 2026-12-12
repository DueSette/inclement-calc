import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// GitHub Pages serves a project site at /<repo>/, so production builds use that base path.
// `npm run dev` keeps the root path.
export default defineConfig(({ command }) => ({
  plugins: [react()],
  base: command === "build" ? "/inclement-calc/" : "/",
}));
