import type { Accessory, Kind } from "./model";
import { legPose } from "./gait";

type Ctx = CanvasRenderingContext2D;
// 同じ形の文字列を毎回 Path2D に解析すると、会社規模ではフレームごとに数千個の一時オブジェクトができ、
// ガベージコレクションで数百msの引っかかりが出る。形は固定なので解析結果を使い回す。
const shapes = new Map<string, Path2D>();
function shape(d: string) {
  let path = shapes.get(d);
  if (!path) {
    path = new Path2D(d);
    if (shapes.size < 4000) shapes.set(d, path);
  }
  return path;
}
export function paint(c: Ctx, d: string, fill: string | CanvasGradient) {
  c.fillStyle = fill;
  c.fill(shape(d));
}
function stroke(c: Ctx, d: string, color: string, width: number) {
  c.strokeStyle = color;
  c.lineWidth = width;
  c.lineCap = "round";
  c.lineJoin = "round";
  c.stroke(shape(d));
}
export function oval(c: Ctx, x: number, y: number, rx: number, ry: number, color: string | CanvasGradient, a = 0) {
  c.beginPath();
  c.ellipse(x, y, rx, ry, a, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
}
function fade(c: Ctx, x: number, y: number, x2: number, y2: number, a: string, b: string) {
  const g = c.createLinearGradient(x, y, x2, y2);
  g.addColorStop(0, a);
  g.addColorStop(1, b);
  return g;
}
export function seeded(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}
export function makeSoil(c: Ctx) {
  const tile = document.createElement("canvas");
  tile.width = 480;
  tile.height = 480;
  const p = tile.getContext("2d")!,
    r = seeded(31);
  for (let i = 0; i < 1250; i++) {
    const x = r() * 480,
      y = r() * 480,
      s = 0.22 + r() * 0.74;
    oval(p, x, y, s, s * 0.63, i % 3 ? "#9f641d25" : "#fff4c940");
  }
  for (let i = 0; i < 22; i++) {
    const x = r() * 480,
      y = r() * 480,
      s = 1 + r() * 1.8;
    oval(p, x, y, s * 1.3, s * 0.62, "#a876343a");
  }
  return c.createPattern(tile, "repeat");
}
export function tuft(c: Ctx, x: number, y: number, scale: number, variant: number) {
  c.save();
  c.translate(x, y);
  c.scale(scale, scale);
  if (variant % 3 === 0) {
    for (let i = 0; i < 4; i++) {
      c.save();
      c.rotate(i * 1.5 + 0.3);
      paint(
        c,
        "M0 0 Q-25 -2 -19 -17 Q-15 -29 -6 -21 Q4 -29 10 -17 Q14 -8 0 0",
        ["#789047", "#8ca65a", "#a6b363", "#647c3e"][i],
      );
      c.restore();
    }
    stroke(c, "M2 0 Q9 13 17 15", "#718245", 2.5);
  } else {
    paint(
      c,
      "M0 0 Q-8 -25 -23 -35 Q-7 -31 3 -9 Q1 -43 9 -53 Q10 -31 7 -11 Q15 -27 28 -31 Q17 -17 11 -1 Z",
      "#608046",
    );
    paint(c, "M3 0 Q-5 -17 -15 -20 Q-4 -20 7 -7 Q13 -19 18 -20 L11 0 Z", "#96a957");
  }
  c.restore();
}
export function stone(c: Ctx, x: number, y: number, s: number) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  oval(c, 1, 2, 7, 2.5, "#af792d50");
  paint(c, "M-6 1 L-4 -3 L1 -5 L6 -1 L5 1 L0 2 Z", "#c0975e");
  paint(c, "M-6 1 L-4 -3 L1 -5 L3 -2 L-1 0 Z", "#dfbc83");
  c.restore();
}
export function nestBack(c: Ctx) {
  oval(c, 5, 11, 100, 33, "#bd7c2e44");
  paint(
    c,
    "M-101 5 Q-99 -8 -83 -15 L-76 -24 Q-64 -30 -47 -28 Q-23 -42 8 -38 L28 -39 Q49 -39 65 -28 L77 -25 L85 -15 Q103 -9 102 5 Q99 23 73 32 Q26 51 -29 43 Q-74 37 -97 19 Z",
    fade(c, 0, -37, 0, 46, "#d5974c", "#c7833d"),
  );
  oval(c, 0, -1, 76, 30, "#a7592c", -0.04);
  oval(c, 0, -3, 69, 25, fade(c, 0, -28, 0, 21, "#482036", "#76372c"), -0.04);
  const r = seeded(124);
  for (let i = 0; i < 42; i++) {
    const a = r() * Math.PI * 2,
      rx = 79 + r() * 17,
      ry = 29 + r() * 8;
    const x = Math.cos(a) * rx,
      y = Math.sin(a) * ry;
    oval(c, x, y, 1 + r() * 3, 0.7 + r() * 1.5, i % 3 ? "#ad703a" : "#efd092", -r() * 0.4);
  }
}
export function nestLip(c: Ctx) {
  paint(
    c,
    "M-78 5 Q-56 26 -9 25 Q48 26 74 6 L70 18 Q41 40 -7 38 Q-53 38 -75 19 Z",
    fade(c, 0, 5, 0, 42, "#e6aa5d", "#cf8c44"),
  );
  for (const [x, y, s] of [
    [-78, 18, 0.85],
    [-45, 32, 0.55],
    [28, 34, 0.65],
    [75, 21, 0.6],
    [95, 17, 0.5],
  ])
    stone(c, x, y, s);
}
export const artSize: Record<Kind, number> = {
  sugar: 27,
  bonbon: 58,
  cookie: 51,
  chocolate: 88,
  lollipop: 79,
  crumb: 16,
  rollcake: 70,
  wholecake: 92,
  watermelon: 100,
  candyhouse: 110,
};
/** いちご（ロールケーキ・ホールケーキの飾り）。(x, y) は実の下端あたり。 */
export function strawberry(c: Ctx, x: number, y: number, s = 1) {
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  paint(c, "M0 8 Q-8 3 -7.5 -2.5 Q-6 -8 0 -7 Q6 -8 7.5 -2.5 Q8 3 0 8 Z", "#e23b4a");
  paint(c, "M0 8 Q4 4 6 -2 Q7.6 2 4 5.5 Z", "#b52636");
  oval(c, -2.8, -2.6, 1.4, 2.3, "#ff9c9c", -0.3);
  for (const [sx, sy] of [
    [-3.4, 1.4],
    [2.2, -0.8],
    [0, 4],
    [3.4, 3],
    [-1, -3.6],
  ])
    oval(c, sx, sy, 0.5, 0.75, "#ffe9a8");
  paint(c, "M0 -7 L-5.5 -9.5 L-2 -8.2 L-0.6 -12 L1.2 -8.2 L5.5 -9.8 L2.2 -6.6 Z", "#4f9a3c");
  c.restore();
}
/** 絞り出したクリーム。 */
export function rosette(c: Ctx, x: number, y: number, s = 1) {
  oval(c, x + 0.6 * s, y + 1.4 * s, 6.2 * s, 3 * s, "#e6d5bd");
  oval(c, x, y, 5.6 * s, 3.6 * s, "#fffaf0");
  oval(c, x - 0.8 * s, y - 2.6 * s, 3.4 * s, 2.5 * s, "#fffdf8");
  oval(c, x - 0.2 * s, y - 4.6 * s, 1.6 * s, 1.4 * s, "#ffffff");
}
/** ロールケーキの輪切り（運び出すかけら）。「の」の字のクリームが見える。 */
function rollSlice(c: Ctx) {
  paint(c, "M-9 4 L9 4 L9 -30 L-9 -30 Z", "#d9994f");
  oval(c, 9, -13, 8, 17, "#c98a45");
  oval(c, 9, -13, 7, 15.4, "#f4cf7d");
  stroke(c, "M9 -26 Q15 -24 15 -13 Q15 -2 9 -2 Q4 -2 4 -12 Q4 -20 9 -20 Q12 -20 12 -13 Q12 -8 9 -8", "#fffaf0", 2.6);
  oval(c, 9, -13, 1.6, 2.4, "#e23b4a");
  oval(c, -2, -31, 5, 3, "#fffaf0");
}
/** ケーキの一切れ（ホールケーキから運び出すかけら）。 */
function cakeSlice(c: Ctx) {
  paint(c, "M-22 4 L14 4 L14 -18 L-22 -18 Z", "#f4cf7d");
  paint(c, "M-22 -9.5 L14 -9.5 L14 -5 L-22 -5 Z", "#fffaf0");
  oval(c, -12, -7.2, 3.4, 1.9, "#e23b4a");
  oval(c, 2, -7.2, 3.4, 1.9, "#e23b4a");
  paint(c, "M-22 -18 L14 -18 L14 -14.5 L-22 -14.5 Z", "#fffaf0");
  paint(c, "M-22 4 L14 4 L14 2 L-22 2 Z", "#e2ad5e");
  paint(c, "M-22 -18 L14 -18 L24 -28 Z", "#fffdf6");
  paint(c, "M14 4 L14 -18 L24 -28 L24 -6 Z", "#ecdcc4");
  strawberry(c, 14, -27, 0.75);
}
/** 切ったスイカ（運び出すかけら）。 */
function melonWedge(c: Ctx) {
  paint(c, "M-25 -2 Q0 10 25 -2 L0 -34 Z", "#e5434d");
  paint(c, "M-27 -2 Q0 12 27 -2 Q0 19 -27 -2 Z", "#3c8a3a");
  stroke(c, "M-24 -1 Q0 10 24 -1", "#eef3d8", 2.2);
  for (const [x, y] of [
    [-8, -9],
    [6, -11],
    [0, -19],
    [-4, -3],
    [10, -3],
  ])
    oval(c, x, y, 1.1, 1.9, "#2b1a14", 0.2);
}
/** お菓子の家の屋根の一枚（運び出すかけら）。 */
function houseTile(c: Ctx) {
  paint(c, "M-17 -1 L-12 -19 L17 -21 L15 -1 Z", "#b9702f");
  paint(c, "M-15 -5 L-11 -17 L15 -19 L13 -5 Z", "#de9450");
  stroke(c, "M-11 -15 Q-5 -12 1 -15 Q7 -18 13 -15", "#fffaf0", 2);
}
function sugar(c: Ctx) {
  paint(c, "M-22 -28 L3 -39 L25 -29 L0 -16 Z", "#fff6d9");
  paint(c, "M-22 -28 L0 -16 L0 9 L-22 -3 Z", "#f6e3b6");
  paint(c, "M0 -16 L25 -29 L24 -3 L0 9 Z", "#ddc298");
  const r = seeded(3);
  for (let i = 0; i < 15; i++) {
    const x = r() * 14 - 18,
      y = r() * 14 - 17;
    oval(c, x, y + x * 0.34, 1.1, 0.8, i % 2 ? "#fff4d7" : "#e3cda5");
  }
  stroke(c, "M-18 -27 L1 -18 L19 -25", "#fff9e8", 1.2);
}
function pop(c: Ctx) {
  c.save();
  c.rotate(-0.17);
  stroke(c, "M3 -30 L50 26", "#b77d41", 10);
  stroke(c, "M3 -32 L49 23", "#fff0c7", 8);
  c.translate(-5, -48);
  c.scale(1, 0.92);
  oval(c, 2, 4, 52, 51, "#bb4f34");
  oval(c, 0, 0, 51, 51, "#f55541");
  const spiral = new Path2D();
  for (let i = 0; i <= 230; i++) {
    const t = i / 230,
      a = t * 13.7 + 0.2,
      r = t * 50;
    const x = Math.cos(a) * r,
      y = Math.sin(a) * r;
    if (!i) spiral.moveTo(x, y);
    else spiral.lineTo(x, y);
  }
  c.save();
  c.beginPath();
  c.arc(0, 0, 50, 0, Math.PI * 2);
  c.clip();
  c.lineCap = "round";
  c.strokeStyle = "#fff1ce";
  c.lineWidth = 10;
  c.stroke(spiral);
  c.restore();
  stroke(c, "M-40 -25 Q-32 -40 -19 -44", "#ffd5ad", 2.4);
  c.restore();
}
function chocolate(c: Ctx, part: number) {
  c.save();
  c.transform(1, 0.17, -0.32, 0.72, 0, -14);
  const cols = part ? 2 : 3,
    rows = part > 1 ? 1 : 2,
    w = cols * 38,
    h = rows * 34,
    x = -w / 2,
    y = -h / 2;
  c.translate(x, y);
  paint(c, `M0 0 H${w} V${h} L${w + 1} ${h + 9} H0 L-3 ${h - 1} Z`, "#703622");
  c.fillStyle = "#82432d";
  c.fillRect(0, 0, w, h);
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      c.save();
      c.translate(i * 38 + 1, j * 34 + 1);
      paint(c, "M0 5 L4 1 L33 1 L36 4 L36 30 L32 32 L0 31 Z", "#96503a");
      paint(c, "M1 5 L5 1 H33 L29 6 L6 8 L2 28 Z", "#dc8f67");
      paint(c, "M7 7 L29 5 L30 24 L6 26 Z", "#ad6248");
      paint(c, "M6 26 L30 24 L35 28 L32 31 L2 30 Z", "#87452f");
      c.restore();
    }
  c.restore();
}
function wrapper(c: Ctx) {
  c.save();
  c.rotate(-0.18);
  c.translate(0, -10);
  for (const flip of [-1, 1]) {
    c.save();
    c.scale(flip, 1);
    paint(c, "M18 -2 L48 -21 L45 -8 L51 2 L47 6 L51 18 L20 8 Z", "#ef9c24");
    paint(c, "M21 2 L47 -17 L42 -6 Z", "#ffcc69");
    paint(c, "M22 3 L46 11 L44 3 Z", "#cf7b19");
    c.restore();
  }
  oval(c, 0, 0, 29, 22, fade(c, -15, -20, 16, 20, "#ffd479", "#f39820"));
  stroke(c, "M-19 -8 Q-11 -18 -2 -17", "#fff0c7", 3);
  stroke(c, "M-22 -5 Q-12 2 6 4 Q15 6 22 13", "#ffe0a1", 3);
  c.restore();
}
function cookie(c: Ctx) {
  c.save();
  c.rotate(-0.19);
  oval(c, 1, -9, 38, 26, "#ab6031");
  oval(c, 0, -14, 38, 26, "#cb854b");
  oval(c, 0, -17, 36, 23, "#edb56c");
  for (const [x, y] of [
    [-12, -24],
    [14, -22],
    [-22, -12],
    [0, -10],
    [20, -7],
    [-2, -30],
  ]) {
    oval(c, x, y, 3, 2, "#ad6a3d", 0.2);
  }
  c.restore();
}
export function candy(c: Ctx, kind: Kind, piece: number, shadow = true) {
  c.save();
  const size = piece && kind !== "chocolate" ? Math.pow(0.76, piece) : 1;
  c.scale(size, size);
  if (shadow) {
    const w = artSize[kind] * (piece ? 0.55 : 0.8);
    oval(c, 3, 7, w, w * 0.19, "#85532239", 0.02);
  }
  switch (kind) {
    case "sugar":
      c.scale(0.66, 0.66);
      sugar(c);
      break;
    case "lollipop":
      pop(c);
      break;
    case "chocolate":
      chocolate(c, piece);
      break;
    case "bonbon":
      wrapper(c);
      break;
    case "cookie":
      cookie(c);
      break;
    case "crumb":
      crumb(c);
      break;
    // 板チョコより大きいお菓子。地面の絵は sweetArt.ts。ここは運び出すかけら（と、ほかに絵の無いとき）。
    case "rollcake":
      rollSlice(c);
      break;
    case "wholecake":
      cakeSlice(c);
      break;
    case "watermelon":
      melonWedge(c);
      break;
    case "candyhouse":
      houseTile(c);
  }
  c.restore();
}

/** かけら: 分解しない1つの仕事。チョコの小さな欠片。 */
export function crumb(c: Ctx) {
  paint(c, "M-9 -4 L-3 -11 L7 -9 L10 -1 L5 4 L-6 4 Z", "#6e3420");
  paint(c, "M-8 -5 L-3 -10 L6 -8 L3 -4 L-5 -3 Z", "#b0643f");
  paint(c, "M3 -4 L6 -8 L9 -1 L5 3 Z", "#8a4a2e");
}
export function ant(
  c: Ctx,
  x: number,
  y: number,
  face: number,
  phase: number,
  mode: "walk" | "carry" | "pull" | "idle",
  accessory: Accessory,
  scale = 1,
) {
  c.save();
  c.translate(x, y);
  c.scale(scale * face, scale);
  const stepping = mode === "walk" || mode === "carry";
  const ink = "#452238",
    cycle = Math.sin(phase),
    stride = stepping ? cycle * 2.7 : 0;
  const bounce = stepping ? Math.abs(Math.cos(phase)) * 0.55 : Math.sin(phase) * 0.28;
  oval(c, 0, 1, 13, 2.6, "#71432340");
  for (const rear of [true, false]) {
    const { hip, knee, ankle } = legPose(phase, rear, stepping, bounce);
    const color = rear ? "#60384a" : ink;
    c.beginPath();
    c.moveTo(hip.x, hip.y);
    c.lineTo(knee.x, knee.y);
    c.lineTo(ankle.x, ankle.y);
    c.lineWidth = rear ? 2.6 : 3;
    c.lineCap = "round";
    c.lineJoin = "round";
    c.strokeStyle = color;
    c.stroke();
    oval(c, ankle.x + 0.8, ankle.y + 0.25, 2.15, 1.15, color);
  }
  c.translate(0, -bounce);
  if (mode === "pull") c.rotate(-0.12 + Math.sin(phase) * 0.035);
  oval(c, -8, -12, 10, 6.9, ink, -0.29);
  oval(c, 0, -15, 6.3, 6.4, ink);
  oval(c, 7, -23, 8.9, 9.1, ink, 0.15);
  stroke(c, "M5 -30 Q0 -39 -4 -35 M10 -30 Q11 -37 15 -35", ink, 1.8);
  oval(c, 11, -24, 1.45, 2.05, "#fff5d6");
  if (accessory === "tie") {
    // 課長: ネクタイ。結び目を首に、剣先を胸へ垂らす。
    paint(c, "M2.2 -20.6 L5.6 -20.2 L5 -17.6 L2.6 -17.8 Z", "#8f2a2a");
    paint(c, "M2.7 -17.9 L4.9 -17.7 L5.6 -10.8 L3.9 -8.6 L2.1 -10.9 Z", "#c8423a");
    stroke(c, "M3 -15.5 L5.1 -14.6 M2.6 -12.6 L5.3 -11.6", "#e9877b", 0.7);
  } else if (accessory === "helmet-yellow" || accessory === "helmet-white") {
    // 係長 = 黄色、一般 = 白のヘルメット。
    const yellow = accessory === "helmet-yellow";
    paint(c, "M-2.2 -25 Q-1.4 -36.5 7.2 -36.4 Q15.6 -36.2 16.2 -25.4 Z", yellow ? "#f2c12e" : "#f6f3ea");
    paint(c, "M-3.6 -25.6 L19 -25.6 Q19.4 -23.6 17 -23.4 L-3 -23.6 Z", yellow ? "#d9a514" : "#cfc8b6");
    stroke(c, "M7.2 -36.2 L7.4 -25.8", yellow ? "#c79410" : "#b9b09b", 1.1);
    stroke(c, "M0.6 -28.6 Q1.4 -33.6 4.6 -35", yellow ? "#fbe38c" : "#ffffff", 1.2);
  } else if (accessory === "cigar") {
    // 社長: 葉巻をくわえる。先が赤く光り、煙がゆっくり上る。
    stroke(c, "M13.5 -19.4 L23.5 -17.6", "#7a4a25", 3);
    stroke(c, "M15.6 -19 L17.4 -18.7", "#d8b04e", 3.1);
    oval(c, 24, -17.5, 1.5, 1.5, "#ff7438");
    const rise = (phase * 0.35) % 1;
    c.save();
    c.globalAlpha = 0.45 * (1 - rise);
    oval(c, 25 + rise * 2.5, -21 - rise * 9, 1.6 + rise * 1.8, 1.4 + rise * 1.5, "#d9d3c7");
    c.globalAlpha = 0.3 * rise;
    oval(c, 26.5 - rise * 2, -27 - rise * 6, 1.3 + rise, 1.1 + rise, "#d9d3c7");
    c.restore();
  } else if (accessory === "scarf") {
    paint(c, "M-1 -19 Q4 -16 9 -18 L7 -15 L1 -16 L-6 -14 L-4 -17 L-10 -20 Z", "#48ad9c");
  } else if (accessory === "cap") {
    paint(c, "M-1 -27 Q0 -37 7 -35 Q12 -35 15 -29 L19 -28 Q19 -26 14 -26 Z", "#fbb933");
    stroke(c, "M1 -28 L16 -27", "#da8d23", 1.5);
  } else {
    paint(c, "M0 -29 L-4 -35 L3 -34 L5 -31 L11 -35 L12 -29 L6 -29 Z", "#ec6858");
  }
  if (mode === "pull" || mode === "carry") {
    stroke(c, "M2 -17 Q8 -13 17 -16 M4 -16 L16 -13", ink, 2.6);
  } else {
    stroke(c, `M2 -17 Q5 -13 ${8 - stride * 0.45} -13`, ink, 2.5);
  }
  c.restore();
}

/** 部屋（チーム）の紋章の色。巣の中の部屋と、巣の外でアリの頭上に出る札で同じ色を使う。 */
export const emblemColor: Record<string, string> = {
  leaf: "#3f8f5a",
  acorn: "#9a6a2f",
  flower: "#c0567a",
  mushroom: "#b2463a",
  drop: "#3f7fb5",
  star: "#c99a1c",
  shell: "#8d6fae",
  clover: "#2f8a7a",
  crown: "#6b3f6e",
  storage: "#8a5a2b",
  nursery: "#c27b4b",
};

/** 紋章を丸い札に描く。r は札の半径。 */
export function emblem(c: Ctx, x: number, y: number, r: number, name: string, ring = "#fff7e4") {
  const color = emblemColor[name] ?? "#7b6a55";
  c.save();
  c.translate(x, y);
  c.beginPath();
  c.arc(0, 0, r, 0, Math.PI * 2);
  c.fillStyle = ring;
  c.fill();
  c.beginPath();
  c.arc(0, 0, r * 0.82, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
  c.scale(r / 10, r / 10);
  const ink = "#fff9ec";
  switch (name) {
    case "leaf":
      paint(c, "M-5 5 Q-6 -5 5 -6 Q6 5 -5 5 Z", ink);
      stroke(c, "M-4 4 L3 -3", color, 1);
      break;
    case "acorn":
      paint(c, "M-4.5 -1 Q-4 6.5 0 7 Q4 6.5 4.5 -1 Z", ink);
      paint(c, "M-5.5 -1 Q0 -7 5.5 -1 Z", "#f4dfb8");
      stroke(c, "M0 -4 L1 -6.5", ink, 1.2);
      break;
    case "flower":
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        oval(c, Math.cos(a) * 3.6, Math.sin(a) * 3.6, 2.7, 2.7, ink);
      }
      oval(c, 0, 0, 2, 2, "#f6c445");
      break;
    case "mushroom":
      paint(c, "M-6 0 Q0 -9 6 0 Z", ink);
      paint(c, "M-1.8 0 L1.8 0 L1.4 5.5 L-1.4 5.5 Z", "#f4dfb8");
      break;
    case "drop":
      paint(c, "M0 -6.5 Q5.5 1 3.6 4.2 Q0 7.5 -3.6 4.2 Q-5.5 1 0 -6.5 Z", ink);
      break;
    case "star":
      paint(c, "M0 -6.5 L1.9 -2 L6.6 -1.8 L3 1.2 L4.2 6 L0 3.4 L-4.2 6 L-3 1.2 L-6.6 -1.8 L-1.9 -2 Z", ink);
      break;
    case "shell":
      paint(c, "M-6 3 Q-5 -6 0 -6 Q5 -6 6 3 Z", ink);
      stroke(c, "M0 3 L0 -5 M0 3 L-3.4 -4 M0 3 L3.4 -4", color, 0.9);
      break;
    case "clover":
      for (const [dx, dy] of [
        [0, -3],
        [-3, 1],
        [3, 1],
      ])
        oval(c, dx, dy, 2.9, 2.9, ink);
      stroke(c, "M0 1 L1.5 6", ink, 1.2);
      break;
    case "crown":
      paint(c, "M-6 4 L-6 -3 L-3 0 L0 -5 L3 0 L6 -3 L6 4 Z", "#f3c84a");
      break;
    case "storage":
      oval(c, 0, 3, 6, 2.6, "#f4dfb8");
      paint(c, "M-4 2 L-1 -4 L2 2 Z", ink);
      paint(c, "M0 2 L3 -2 L6 2 Z", "#f4dfb8");
      break;
    case "nursery":
      oval(c, -2.4, 1, 3.4, 4.4, ink);
      oval(c, 3, 2, 2.4, 3.2, "#f4dfb8");
      break;
    default:
      oval(c, 0, 0, 3, 3, ink);
  }
  c.restore();
}
