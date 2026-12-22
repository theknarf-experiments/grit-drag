import type { Explorer, Place } from "../src/explorer.ts";

/** Drag a token up (-1) or down (1) to the next stop, as the editor would. */
export async function drag(explorer: Explorer, from: Place, tokenId: string, direction: number) {
  await explorer.lookAhead(from, tokenId);
  const track = explorer.tracks(from)!.get(tokenId)?.find((t) => Math.sign(t.dLine) === direction);
  if (!track) throw new Error(`Nowhere to go in direction ${direction}`);
  return { name: track.candidate.rule.name, place: explorer.follow(from, track.candidate) };
}
