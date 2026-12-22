export type Lang = "typescript" | "rust";
export type GritRange = {
  start: { line: number; column: number };
  end: { line: number; column: number };
  /** Despite the name, UTF-16 offsets in the WASM build, so they index JS strings directly. */
  startByte: number;
  endByte: number;
};
export type GritFile = {
  content: string;
  variables: { name: string; ranges: GritRange[] }[];
  ranges: GritRange[];
};
export type GritResult =
  | { __typename: "Rewrite"; original: GritFile; rewritten: GritFile }
  | ({ __typename: "Match" } & GritFile)
  | { __typename: "AnalysisLog"; message: string }
  | { __typename: "DoneFile" | "PatternInfo" | "InputFile" };

/** Something that can run a GritQL query over one file. */
export type Backend = (query: { pattern: string; path: string; code: string }) => Promise<GritResult[]>;

const LANGS: Record<Lang, { header: string; path: string }> = {
  typescript: { header: "engine marzano(0.1)\nlanguage js(typescript)\n\n", path: "code.ts" },
  rust: { header: "engine marzano(0.1)\nlanguage rust\n\n", path: "code.rs" },
};

export class Grit {
  constructor(private backend: Backend, private onDispose = () => {}) {}

  /** Run a pattern. Returns null if nothing matched; throws if the pattern is broken. */
  async run(lang: Lang, pattern: string, code: string) {
    const { header, path } = LANGS[lang];
    const results = await this.backend({ pattern: header + pattern, path, code });
    for (const r of results) {
      if (r.__typename === "Rewrite") return { original: r.original, rewritten: r.rewritten.content };
      if (r.__typename === "Match") return { original: r as GritFile, rewritten: code };
    }
    // Grit also logs about results it isn't sure of, so a log only counts as an error on its own.
    for (const r of results) if (r.__typename === "AnalysisLog") throw new Error(r.message);
    return null;
  }

  dispose() {
    this.onDispose();
  }
}

/** Run Grit in web workers, so that working out what a drag could do never holds up the drag itself. */
export function createGrit({ workers = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 4) - 1)) } = {}): Grit {
  type Job = { query: Parameters<Backend>[0]; resolve: (r: GritResult[]) => void; reject: (e: Error) => void };
  const idle: Worker[] = [];
  const all: Worker[] = [];
  const queue: Job[] = [];
  const running = new Map<Worker, Job>();
  let disposed = false;

  const next = () => {
    while (queue.length) {
      const worker = idle.pop() ?? (all.length < workers ? spawn() : undefined);
      if (!worker) return;
      const job = queue.shift()!;
      running.set(worker, job);
      worker.postMessage(job.query);
    }
  };
  const finish = (worker: Worker, settle: (job: Job) => void) => {
    const job = running.get(worker);
    running.delete(worker);
    if (job) settle(job);
  };
  const spawn = () => {
    const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    all.push(worker);
    worker.onmessage = ({ data }) => {
      finish(worker, (job) => (data.error === undefined ? job.resolve(data.results) : job.reject(new Error(data.error))));
      idle.push(worker);
      next();
    };
    // A worker that dies is dropped; the next job starts a new one.
    worker.onerror = (e) => {
      all.splice(all.indexOf(worker), 1);
      worker.terminate();
      finish(worker, (job) => job.reject(new Error(e.message || "The Grit worker failed to load")));
      next();
    };
    return worker;
  };
  return new Grit(
    (query) => new Promise((resolve, reject) => {
      if (disposed) return reject(new Error("This Grit instance has been disposed"));
      queue.push({ query, resolve, reject });
      next();
    }),
    () => {
      disposed = true;
      for (const w of all) w.terminate();
      for (const job of [...queue.splice(0), ...running.values()]) job.reject(new Error("This Grit instance has been disposed"));
    },
  );
}
