/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set by the build; see vite.config.ts. Without it there's no link to the source. */
  readonly VITE_REPO_URL?: string;
}
