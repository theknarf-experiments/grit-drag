import { type Draggable, DraggableRenderer, type DragStatus, translate } from "dragology";
import { useMemo } from "react";
import type { Track } from "../engine.ts";
import type { Explored, Explorer, Place } from "../explorer.ts";
import { layout, type Pos, type Token, widthOf } from "../tokens.ts";
import { BASELINE, CH, FONT, FONT_SIZE, LINE, PAD_TOP, PAD_X } from "./metrics.ts";
import tokenCss from "./tokens.module.css";
import { followTrack } from "./track.ts";

export type CodeState = Place & {
  /** Changes when the code is typed rather than dragged, so there's nothing to animate from. */
  generation: number;
  /** Lines the view has scrolled by during a drag; see Track.shift. */
  shift: number;
  /** How far the dragged token has ended up to the right of the pointer; see followTrack. */
  slip: number;
};

const PAD_Y = PAD_TOP + LINE / 2;

// Dragology renders candidate states over and over, so remember each one's layout.
const layouts = new WeakMap<Token[], Map<string, Pos>>();
function layoutOf(tokens: Token[]) {
  let l = layouts.get(tokens);
  if (!l) layouts.set(tokens, (l = layout(tokens)));
  return l;
}

const xy = (p: Pos, shift: number) => ({ x: PAD_X + p.col * CH, y: PAD_Y + (p.line + shift) * LINE });

/** Where a label can go without covering the code on a line. */
function lineEnd(tokens: Token[], line: number) {
  const at = layoutOf(tokens);
  let col = 0;
  for (const t of tokens) {
    const p = at.get(t.id);
    if (p?.line === line) col = Math.max(col, p.col + widthOf(t.text));
  }
  return PAD_X + col * CH + 24;
}

/** The path a token takes to one candidate, with the rule's name at the far end. */
function trackMark(a: { x: number; y: number }, width: number, labelX: number, track: Track, active: boolean) {
  const x1 = a.x + width / 2;
  const x2 = x1 + track.dCol * CH;
  const y2 = a.y + track.dLine * LINE;
  const { name, color } = track.candidate.rule;
  const labelW = name.length * 6.7 + 16;
  // Past the end of the line for vertical tracks, above horizontal ones, to stay off the code.
  const [lx, ly] = track.dLine === 0 ? [x2 - labelW / 2, y2 - 34] : [labelX, y2 - 9];
  return (
    <g opacity={active ? 1 : 0.45} pointerEvents="none">
      <line x1={x1} y1={a.y} x2={x2} y2={y2} stroke={color} strokeWidth={active ? 2.5 : 1.5}
        strokeDasharray={active ? "none" : "2 5"} strokeLinecap="round" />
      <circle transform={translate(x2, y2)} r={active ? 5 : 4} fill={active ? color : "#fff"} stroke={color} strokeWidth={1.5} />
      <g transform={translate(lx, ly)}>
        <rect width={labelW} height={18} rx={9} fill={active ? color : "#fff"} stroke={color} />
        <text transform={translate(labelW / 2, 13)} textAnchor="middle" fontSize={11} fontWeight={600}
          fontFamily="system-ui, sans-serif" fill={active ? "#fff" : color}>{name}</text>
      </g>
    </g>
  );
}

function makeDraggable(explorer: Explorer): Draggable<CodeState> {
  // Which tokens are moving together in each state offered to Dragology, and in which color.
  const heldIn = new WeakMap<CodeState, Track>();
  let lastHeld: { id: string; track: Track } | null = null;
  return ({ state, d, draggedId }) => {
    const at = layoutOf(state.tokens);
    // Looked up on every render, since the explorer keeps finding out more during a drag.
    const tracks = explorer.tracks(state);
    const holding = draggedId ? heldIn.get(state) ?? (lastHeld?.id === draggedId ? lastHeld.track : tracks?.get(draggedId)?.[0]) : undefined;
    if (draggedId && holding) lastHeld = { id: draggedId, track: holding };
    const held = new Set(holding?.held);
    return (
      <g>
        {state.tokens.filter((t) => t.kind !== "ws").map((t) => {
          const pos = at.get(t.id)!;
          const here = xy(pos, state.shift);
          const own = tracks?.get(t.id);
          const width = widthOf(t.text) * CH;
          return (
            <g
              id={t.id}
              transform={translate(here.x, here.y)}
              data-token={t.id}
              dragologyZIndex={held.has(t.id) ? "/1" : false}
              dragologyOnDrag={own && (() => {
                const labels = own.map((track) => {
                  const line = pos.line + track.dLine;
                  return Math.max(lineEnd(state.tokens, line), lineEnd(track.candidate.tokens, line - track.shift));
                });
                return d.closest(
                  own.map((track, i) => {
                    const from = { ...state };
                    const to: CodeState = {
                      generation: state.generation,
                      ...explorer.follow({ tokens: state.tokens, back: state.back, passing: state.passing }, track.candidate),
                      shift: state.shift + track.shift,
                      slip: state.slip + (track.dLine ? track.dCol * CH : 0),
                    };
                    heldIn.set(from, track);
                    heldIn.set(to, track);
                    const target = { x: here.x + track.dCol * CH, y: here.y + track.dLine * LINE };
                    return d.between([from, to]).with(followTrack(here, target, state.slip)).withOverlay(
                      <g>
                        {own.map((other, j) => j !== i && trackMark(here, width, labels[j], other, false))}
                        {trackMark(here, width, labels[i], track, true)}
                      </g>);
                  }),
                  { lockPast: 12 },
                ).withSnapRadius(1, { chain: true }); // on arrival, carry on dragging from there
              })}
            >
              <rect transform={translate(-1, -LINE / 2)} width={width + 2} height={LINE}
                fill="#fff" fillOpacity={held.has(t.id) ? 0.85 : 0} />
              <rect transform={translate(-1, -LINE / 2)} width={width + 2} height={LINE} rx={3}
                fill={holding?.candidate.rule.color ?? "#000"} fillOpacity={held.has(t.id) ? 0.13 : 0} />
              <text className={tokenCss[t.kind]} transform={translate(0, BASELINE)} fontSize={FONT_SIZE}
                fontFamily={FONT} xmlSpace="preserve">{t.text}</text>
            </g>
          );
        })}
      </g>
    );
  };
}

/** Invisible until a drag starts: it's a copy of the editor's text, in the same place. */
export function Stage(props: {
  state: CodeState;
  explorer: Explorer;
  explored: Explored;
  onDrag: (s: CodeState) => void;
  onDrop: (s: CodeState) => void;
  onStatus: (s: DragStatus<CodeState>) => void;
}) {
  const { state, explorer, explored, onDrag, onDrop, onStatus } = props;
  const draggable = useMemo(() => makeDraggable(explorer), [explorer, explored]);
  const size = useMemo(() => {
    let width = 0;
    let height = 0;
    const at = layoutOf(state.tokens);
    for (const t of state.tokens) {
      const p = at.get(t.id);
      if (!p) continue;
      width = Math.max(width, PAD_X + (p.col + widthOf(t.text)) * CH);
      height = Math.max(height, PAD_TOP + (p.line + 1) * LINE);
    }
    return { width: Math.ceil(width), height };
  }, [state]);
  return (
    <DraggableRenderer draggable={draggable} state={state} onDragState={onDrag} onDropState={onDrop}
      onDragStatus={onStatus} {...size} />
  );
}
