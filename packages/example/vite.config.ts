import { execFileSync } from "node:child_process";
import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

/**
 * Where this checkout came from, for the link back to the source. CI passes it in; locally it comes
 * from the git remote, so it's never written down in the app.
 */
function repoUrl(): string | undefined {
  if (process.env.VITE_REPO_URL) return process.env.VITE_REPO_URL;
  try {
    const remote = execFileSync("git", ["remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    const ssh = /^git@([^:]+):(.+?)(?:\.git)?$/.exec(remote);
    return ssh ? `https://${ssh[1]}/${ssh[2]}` : remote.replace(/\.git$/, "") || undefined;
  } catch {
    return undefined; // No git or no remote, so no link.
  }
}

// Vite makes VITE_ variables from the environment available as `import.meta.env.VITE_...`.
const repo = repoUrl();
if (repo) process.env.VITE_REPO_URL = repo;

export default defineConfig({
  // GitHub Pages serves the site from /<repo>/.
  base: process.env.BASE_PATH || "/",
  plugins: [react()],
  // Use the library's TypeScript source, so changes to it show up without a build.
  resolve: { conditions: ["source", ...defaultClientConditions] },
  worker: { format: "es" },
});
