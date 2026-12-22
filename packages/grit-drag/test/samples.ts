import type { Lang } from "../src/grit.ts";

export const SAMPLES: Record<Lang, string> = {
  typescript: `function cheap(price: number): number {
  if (price < 900) {
    return price;
  } else {
    return 900;
  }
}

function ladder(): number {
  const gamma = 425;
  const alpha = 100;
  const bravo = 250;
  return alpha + bravo + gamma;
}

function blend(red: number, green: number): number {
  return red * 2 + green;
}

const mixture = blend(10, 200) + blend(30, 600);
`,
  rust: `fn cheap(price: u32) -> u32 {
    if price < 900 {
        price
    } else {
        900
    }
}

fn ladder() -> u32 {
    let gamma = 425;
    let alpha = 100;
    let bravo = 250;
    alpha + bravo + gamma
}

fn blend(red: u32, green: u32) -> u32 {
    red * 2 + green
}

fn main() {
    let mixture = blend(10, 200) + blend(30, 600);
}
`,
};
