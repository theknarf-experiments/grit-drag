import { type DragFrame, type DragInitContext, type DragSpecData, modifier, Modifier, Vec2 } from "dragology";

type Point = { x: number; y: number };

/**
 * Moves the token along a straight track from `a` to `b` (wrapping a `d.between` of the two states).
 *
 * Up and down tracks go by the pointer's height alone. Pulling something onto its own line usually
 * shifts it sideways too, and nobody should have to aim for that. The token then ends up off to the
 * side of the pointer by some amount, which is `slip`.
 */
class FollowTrack<T extends object> extends Modifier<T> {
  readonly name = "followTrack";

  constructor(ctx: DragInitContext<T>, inner: DragSpecData<T>, readonly a: Point, readonly b: Point, readonly slip: number) {
    super(ctx, inner);
  }

  frame({ pointer }: DragFrame) {
    const { a, b, ctx: { anchorPos: anchor } } = this;
    const dx = pointer.x + this.slip - (a.x + anchor.x);
    const dy = pointer.y - (a.y + anchor.y);
    const vertical = a.y !== b.y;
    const along = vertical ? dy / (b.y - a.y) : dx / (b.x - a.x);
    const t = Math.min(1, Math.max(0, along));
    const past = Math.abs(along - t) * Math.abs(vertical ? b.y - a.y : b.x - a.x);
    const result = this.inner.run({
      pointer: Vec2(a.x + (b.x - a.x) * t + anchor.x, a.y + (b.y - a.y) * t + anchor.y),
    });
    // How badly this track fits the pointer, which is how d.closest picks one.
    return { ...result, gap: past + (vertical ? Math.abs(dx) / 2 : Math.abs(dy)) };
  }
}
export const followTrack = modifier(FollowTrack);
