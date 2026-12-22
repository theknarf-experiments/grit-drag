import { type Analysis, analyze, type Candidate, type Track, tracksByToken } from "./engine.ts";
import type { Grit, Lang } from "./grit.ts";
import type { Rule } from "./rules.ts";
import type { Token } from "./tokens.ts";

export type Explored = { analysis: Analysis; tracks: Map<string, Track[]> };

/** A version of the code, and how dragging got there. */
export type Place = {
  tokens: Token[];
  /** Where the last step came from, and the candidate that leads back to it. */
  back?: { place: Place; candidate: Candidate };
  /** Whether a drag is passing through, rather than starting here. */
  passing?: boolean;
};

/**
 * Knows where each version of the code can go next. A drag passes through several versions, and
 * Dragology needs the options for each one synchronously, so this works them out ahead of time.
 */
export class Explorer {
  private known = new Map<string, Explored>();
  private pending = new Map<string, Promise<Explored>>();
  private keys = new WeakMap<Token[], string>();
  private withBack = new WeakMap<Candidate, { from: Explored; passing: boolean; tracks: Explored["tracks"] }>();

  constructor(readonly grit: Grit, readonly lang: Lang, readonly rules: Rule[]) {}

  /** Going somewhere and back gives new token arrays with the same ids, which count as the same version. */
  private key(tokens: Token[]) {
    let k = this.keys.get(tokens);
    if (k === undefined) this.keys.set(tokens, (k = tokens.map((t) => (t.kind === "ws" ? t.text : t.id)).join("\0")));
    return k;
  }

  get(tokens: Token[]): Explored | undefined {
    return this.known.get(this.key(tokens));
  }

  explore(tokens: Token[]): Promise<Explored> {
    const key = this.key(tokens);
    const known = this.known.get(key);
    if (known) return Promise.resolve(known);
    let job = this.pending.get(key);
    if (!job) {
      job = analyze(this.grit, this.lang, tokens, this.rules).then((analysis) => {
        const result = { analysis, tracks: tracksByToken(tokens, analysis.candidates) };
        if (this.known.size > 1000) this.known.clear(); // typing makes a new version per pause
        this.known.set(key, result);
        this.pending.delete(key);
        return result;
      });
      this.pending.set(key, job);
    }
    return job;
  }

  /** Where each token can be dragged from here, counting back the way it came. Undefined until explored. */
  tracks({ tokens, back, passing = false }: Place): Map<string, Track[]> | undefined {
    const explored = this.get(tokens);
    if (!explored || !back) return explored?.tracks;
    const cached = this.withBack.get(back.candidate);
    if (cached?.from === explored && cached.passing === passing) return cached.tracks;
    // Often a rule leads back too, as Inline does after Extract. Its own name says more than "Undo".
    const { candidates } = explored.analysis;
    const same = candidates.find((c) => this.key(c.tokens) === this.key(back.place.tokens));
    // Mid-drag, turning around means going back. Once dropped, that's just one more option.
    const tracks = tracksByToken(tokens, same ? candidates : [...candidates, back.candidate], passing ? same ?? back.candidate : undefined);
    this.withBack.set(back.candidate, { from: explored, passing, tracks });
    return tracks;
  }

  /** The place that following a candidate leads to. */
  follow(from: Place, candidate: Candidate): Place {
    if (from.back && this.key(candidate.tokens) === this.key(from.back.place.tokens)) return from.back.place;
    const name = `Undo ${candidate.rule.name.replace(/^./, (x) => x.toLowerCase())}`;
    const undo = { rule: { ...candidate.rule, name }, tokens: from.tokens, regions: candidate.regions };
    return { tokens: candidate.tokens, back: { place: from, candidate: undo }, passing: true };
  }

  /** Explore this place, then everywhere that dragging one of its tokens leads to. */
  async lookAhead(place: Place, tokenId: string) {
    await this.explore(place.tokens);
    await Promise.all((this.tracks(place)?.get(tokenId) ?? []).map((t) => this.explore(t.candidate.tokens)));
  }
}
