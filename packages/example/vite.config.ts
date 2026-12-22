import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Use the library's TypeScript source, so changes to it show up without a build.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  worker: { format: "es" },
});
