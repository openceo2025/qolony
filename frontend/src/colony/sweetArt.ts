import { candy, oval, paint, rosette, strawberry } from "./art";
import type { Food } from "./model";
import { BAR, chocolateSquares, sweetRegions, type BitState, type SweetKind, type SweetRegion } from "./liveModel";

// 実タスクのお菓子。PoC の絵柄（art.ts）のまま、割れ方と欠け方だけを足す。
// 大きさは種類ごとにいつも同じ（2026-11-28 社長指摘: 割る前の板チョコが小さすぎた）。
// 最初は大きな1つのまま。割る（子タスクを作る）と同じ大きさの中に割れ目が入り、
// 運び去られた（完了した）かけらの分だけ欠けていく。欠けた所には小さなくずだけ残す。
// - 板チョコ: 4×3 の升の1枚。1階層目の子ごとに割れ、その下の末端ごとに升を分ける。
// - 包みキャンディー: 手つかずで割っていない間は包まれている。割るか食べ始めると包みがほどけ、扇（子）と輪（孫）が見える。
// - 角砂糖: 大きな1粒。割ると同じ大きさの中で小さな粒に分かれる。
// - 板チョコより大きい4つ（ロールケーキ・ホールケーキ・スイカ・お菓子の家）は下の方にまとめて書いた。

type Ctx = CanvasRenderingContext2D;

function crumbs(c: Ctx, x: number, y: number, color: string) {
  oval(c, x - 4, y + 2, 1.6, 1, color);
  oval(c, x + 3, y - 1, 1.2, 0.8, color);
}

function bite(c: Ctx, x: number, y: number, r: number, color: string) {
  // 食べている途中のかけら。端がかじり取られている。
  c.beginPath();
  c.arc(x, y, r, 0, Math.PI * 2);
  c.arc(x + r * 0.9, y - r * 0.5, r * 0.55, 0, Math.PI * 2);
  c.fillStyle = color;
  c.fill();
}

/** 割れたかけらどうしのすき間。 */
const CRACK = 5;

function chocolate(c: Ctx, groups: BitState[][]) {
  const { cells, cols, rows, owner } = chocolateSquares(groups);
  const sw = BAR.w / cols,
    sh = BAR.h / rows;
  const cracks = (cells[cells.length - 1]?.group ?? 0) * CRACK;
  c.save();
  c.transform(1, 0.17, -0.32, 0.72, 0, -14);
  c.translate(-(BAR.w + cracks) / 2, -BAR.h / 2);
  const lastSquare = new Map<number, number>();
  owner.forEach((cell, s) => lastSquare.set(cell, s));
  const crumbed = new Set<number>();
  owner.forEach((cellIndex, s) => {
    const cell = cells[cellIndex];
    const col = Math.floor(s / rows),
      row = s % rows;
    const x = col * sw + cell.group * CRACK,
      y = row * sh;
    if (cell.state === "done") {
      // 運び去られたかけら。升ごとには描かず、くずを1か所だけ残す。
      if (!crumbed.has(cellIndex)) {
        crumbed.add(cellIndex);
        crumbs(c, x + sw / 2, y + sh / 2, "#82432d");
      }
      return;
    }
    c.save();
    c.translate(x, y);
    c.scale(sw / 38, sh / 34);
    paint(c, "M0 0 H38 V34 L39 43 H0 L-3 33 Z", "#703622");
    c.fillStyle = "#82432d";
    c.fillRect(0, 0, 38, 34);
    c.translate(1, 1);
    paint(c, "M0 5 L4 1 L33 1 L36 4 L36 30 L32 32 L0 31 Z", "#96503a");
    paint(c, "M1 5 L5 1 H33 L29 6 L6 8 L2 28 Z", "#dc8f67");
    paint(c, "M7 7 L29 5 L30 24 L6 26 Z", "#ad6248");
    paint(c, "M6 26 L30 24 L35 28 L32 31 L2 30 Z", "#87452f");
    if (cell.state === "active" && lastSquare.get(cellIndex) === s) bite(c, 33, 4, 7, "#4a1f14");
    c.restore();
  });
  c.restore();
}

const orange = ["#f39820", "#ffb547", "#f7a93a", "#ffc463"];
function bonbon(c: Ctx, groups: BitState[][], t: number) {
  // 割ったら中が見えるように包みをほどく。割らずに手つかずの間だけ包まれている。
  const opened = groups.length > 1 || groups.some((g) => g.length > 1 || g.some((s) => s !== "open"));
  if (!opened) {
    c.save();
    c.scale(1.25, 1.25);
    candy(c, "bonbon", 0, true);
    c.restore();
    return;
  }
  c.save();
  c.translate(0, -12);
  c.scale(1.35, 1.35);
  // ほどいた包み紙が下に広がっている
  oval(c, 3, 8, 46, 9, "#85532230");
  paint(c, "M-50 2 L-30 -14 L-12 -8 L12 -10 L32 -15 L52 0 L34 14 L10 12 L-14 15 L-34 12 Z", "#ffcc69");
  paint(c, "M-50 2 L-30 -14 L-26 -2 L-34 12 Z", "#ef9c24");
  paint(c, "M52 0 L32 -15 L30 -2 L34 14 Z", "#ef9c24");
  const r = 25,
    n = Math.max(1, groups.length);
  groups.forEach((group, i) => {
    const a0 = -Math.PI / 2 + (i / n) * Math.PI * 2,
      a1 = -Math.PI / 2 + ((i + 1) / n) * Math.PI * 2;
    const rings = Math.max(1, group.length);
    group.forEach((state, j) => {
      const r0 = r * Math.sqrt(j / rings),
        r1 = r * Math.sqrt((j + 1) / rings);
      if (state === "done") return;
      c.beginPath();
      c.arc(0, 0, r1, a0, a1);
      if (r0 > 0) c.arc(0, 0, r0, a1, a0, true);
      else c.lineTo(0, 0);
      c.closePath();
      c.fillStyle = orange[(i + j) % orange.length];
      c.fill();
      c.strokeStyle = "#fff0c7";
      c.lineWidth = 1.2;
      c.stroke();
      if (state === "active") {
        const a = (a0 + a1) / 2,
          m = (r0 + r1) / 2;
        // かじられた跡がかすかに脈打つ
        c.globalAlpha = 0.65 + 0.2 * Math.sin(t * 4);
        bite(c, Math.cos(a) * m, Math.sin(a) * m, 3.2, "#b8641c");
        c.globalAlpha = 1;
      }
    });
  });
  c.strokeStyle = "#fff0c7";
  c.lineWidth = 3;
  c.beginPath();
  c.arc(0, 0, r * 0.72, Math.PI * 1.1, Math.PI * 1.4);
  c.stroke();
  c.restore();
}

/** 割る前の角砂糖の大きさ（PoC の角砂糖に対する倍率）。割った粒はこの中に収める。 */
const SUGAR_SCALE = 1.55;

function sugarPile(c: Ctx, groups: BitState[][], t: number) {
  const states = groups.map((g) => g[0] ?? "open");
  if (states.length <= 1) {
    if (states[0] === "done") return;
    c.save();
    c.scale(SUGAR_SCALE, SUGAR_SCALE);
    if (states[0] === "active") c.rotate(Math.sin(t * 6) * 0.03);
    candy(c, "sugar", 0, true);
    c.restore();
    return;
  }
  // 大きな1粒と同じ広さの中に、割った数だけ小さな粒を並べる。
  const perRow = Math.ceil(Math.sqrt(states.length));
  const rows = Math.ceil(states.length / perRow);
  const s = (SUGAR_SCALE / Math.max(perRow, rows)) * 1.15;
  const step = 31 * s;
  oval(c, 2, 6, 24 * SUGAR_SCALE, 6, "#85532230");
  // 奥の段から描いて手前を重ねる
  for (let row = rows - 1; row >= 0; row--) {
    for (let col = 0; col < perRow; col++) {
      const i = row * perRow + col;
      if (i >= states.length) continue;
      const x = (col - (perRow - 1) / 2) * step + (row % 2) * step * 0.18,
        y = -row * step * 0.5;
      if (states[i] === "done") {
        crumbs(c, x, y, "#e3cda5");
        continue;
      }
      c.save();
      c.translate(x, y + (states[i] === "active" ? Math.sin(t * 6 + i) * 0.8 : 0));
      c.scale(s, s);
      candy(c, "sugar", 0, false);
      c.restore();
    }
  }
}

// ---- 板チョコより大きいお菓子（2026-12-10 社長要望） ----
// ロールケーキ（1本）→ ホールケーキ（皿の上のまるごと）→ スイカ（半分に切った大玉）→ お菓子の家 と、
// 一回りずつ大きくなる。板チョコより太い1本 → まるいケーキまるごと → それより大きな果物 → 家そのもの、と
// 見ただけで大小が分かるものを選んだ（ショートケーキの一切れは板チョコと同じくらいに見えたのでやめた）。
// どれも区画（liveModel.sweetRegions）に分けて、かけら（末端）ごとに受け持たせる。運び去られた区画は欠け、
// 欠けたところには切り口（「の」の字のクリーム・スポンジとクリームの層・赤い果肉）が見える。
// 食べている区画にはかじった跡を描く。

const SPONGE = "#f4cf7d",
  BAKED = "#e2ad5e",
  CREAM = "#fffaf0",
  CREAM_SHADE = "#ecdcc4",
  BERRY = "#e23b4a";
/** 区画の数（最初の数・最大）。かけらがこれより多いと、隣どうしをまとめて描く。 */
const REGIONS: Record<"rollcake" | "wholecake" | "watermelon" | "candyhouse", [number, number]> = {
  rollcake: [6, 12],
  wholecake: [8, 16],
  watermelon: [8, 16],
  candyhouse: [12, 24],
};
/** スポンジの中のクリームの層（下からの高さの割合）。いちばん上は外側のクリーム。 */
const LAYERS: [number, number][] = [
  [0.33, 0.47],
  [0.74, 0.84],
  [0.87, 1],
];

/** 縦の切り口（下の辺 A→B、高さ h）に、スポンジとクリームの層といちごの断面を描く。 */
function cutFace(c: Ctx, ax: number, ay: number, bx: number, by: number, h: number, berries: number) {
  const band = (a: number, b: number, color: string) => {
    c.beginPath();
    c.moveTo(ax, ay - a * h);
    c.lineTo(bx, by - a * h);
    c.lineTo(bx, by - b * h);
    c.lineTo(ax, ay - b * h);
    c.closePath();
    c.fillStyle = color;
    c.fill();
  };
  band(0, 1, SPONGE);
  for (const [a, b] of LAYERS) band(a, b, CREAM);
  band(0, 0.06, BAKED);
  for (let i = 1; i <= berries; i++) {
    const k = i / (berries + 1);
    oval(c, ax + (bx - ax) * k, ay + (by - ay) * k - 0.4 * h, 4.2, 2.6, BERRY);
    oval(c, ax + (bx - ax) * k, ay + (by - ay) * k - 0.4 * h, 2, 1.2, "#ff8f8f");
  }
}

/**
 * ロールケーキ1本。寝かせた1本を左から輪切りの区画に分け、欠けたところには「の」の字の切り口が見える。
 * 右の端はいつも切り口（ロールケーキらしさ）。左の端は丸い焼き色の端。
 */
const ROLL = { left: -84, right: 80, r: 40, base: 28, cap: 0.4 };
const ROLL_SKIN = "#c98a45";
function rollFace(c: Ctx, x: number, cy: number) {
  const { r, cap } = ROLL;
  c.save();
  c.translate(x, cy);
  c.scale(cap, 1);
  oval(c, 0, 0, r, r, ROLL_SKIN);
  oval(c, 0, 0, r * 0.9, r * 0.92, SPONGE);
  // 「の」の字のクリーム（外から中へ渦を巻く）。真ん中にいちご。
  c.strokeStyle = CREAM;
  c.lineWidth = r * 0.17;
  c.lineCap = "round";
  c.beginPath();
  const turns = Math.PI * 4.2;
  for (let a = 0; a <= turns; a += 0.12) {
    const rr = r * 0.78 - r * 0.6 * (a / turns);
    const px = rr * Math.cos(a - Math.PI / 2),
      py = rr * Math.sin(a - Math.PI / 2);
    if (a === 0) c.moveTo(px, py);
    else c.lineTo(px, py);
  }
  c.stroke();
  oval(c, 0, 0, r * 0.17, r * 0.17, BERRY);
  c.restore();
}
function rollcake(c: Ctx, groups: BitState[][]) {
  const regions = sweetRegions(groups, ...REGIONS.rollcake);
  const n = regions.length;
  const { left, right, r, base, cap } = ROLL;
  const cy = base - r;
  const step = (right - left) / n;
  const shift = -(regions[n - 1].group * CRACK) / 2;
  const skin = c.createLinearGradient(0, cy - r, 0, cy + r);
  skin.addColorStop(0, "#f3cf93");
  skin.addColorStop(0.42, "#e3a95e");
  skin.addColorStop(1, "#b5763a");
  oval(c, -2, base + 1, (right - left) / 2 + 26, 12, "#85532230");
  const span = (i: number) => {
    const off = regions[i].group * CRACK + shift;
    return { x0: left + i * step + off, x1: left + (i + 1) * step + off, off };
  };
  // 胴と切り口を左から。右隣が無い（運び去られた・割れ目・右の端）ところだけ切り口を見せる。
  regions.forEach((region, i) => {
    const { x0, x1 } = span(i);
    if (region.state === "done") {
      crumbs(c, (x0 + x1) / 2, base - 3, BAKED);
      return;
    }
    const prev = regions[i - 1];
    if (!prev || prev.state === "done" || prev.group !== region.group) {
      // 左の端は丸い（手前から見えるのは焼き色の外側だけ）。
      c.beginPath();
      c.ellipse(x0, cy, r * cap, r, 0, Math.PI / 2, Math.PI * 1.5);
      c.fillStyle = skin;
      c.fill();
    }
    c.fillStyle = skin;
    c.fillRect(x0, cy - r, x1 - x0 + 0.5, r * 2);
    // てっぺんの照り
    c.fillStyle = "#fff3d655";
    c.fillRect(x0, cy - r * 0.78, x1 - x0 + 0.5, r * 0.16);
    const next = regions[i + 1];
    if (!next || next.state === "done" || next.group !== region.group) rollFace(c, x1, cy);
  });
  // 上の飾り（クリームといちご）。位置は区画に関係なく決めておく（割っても動かない）。
  for (let lx = left + 12, k = 0; lx < right - 4; lx += 26, k++) {
    const i = Math.min(n - 1, Math.floor((lx - left) / step));
    if (regions[i].state === "done") continue;
    const x = lx + span(i).off;
    rosette(c, x, cy - r - 1, 1.05);
    if (k % 2 === 0) strawberry(c, x + 1, cy - r - 4, 1.05);
  }
  regions.forEach((region, i) => {
    if (region.state === "active" && region.last) bite(c, span(i).x1 - 3, cy - r + 6, 6, SPONGE);
  });
}

interface Pie {
  r: number;
  k: number;
  h: number;
  base: number;
  /** 下の縁の半径（上の縁に対する割合）。スイカは丸いので小さい。 */
  bottom: number;
}
interface PiePaint {
  /** 運び去られた区画の隣に見える縦の切り口（角度 a）。 */
  face: (a: number) => void;
  /** 手前に見える側面（s〜e、0〜π の範囲）。 */
  band: (s: number, e: number) => void;
  top: (a0: number, a1: number) => void;
  deco: (mid: number, region: SweetRegion, index: number) => void;
  bitten: (mid: number) => void;
  eaten: (mid: number) => void;
}
/**
 * 丸いお菓子（ホールケーキ・スイカ）を扇の区画に切り分けて描く。最初の区画は手前の真ん中。
 * 奥の区画から描き、運び去られた区画の隣では、こちらを向いた切り口だけを描く。
 */
function pie(c: Ctx, regions: SweetRegion[], g: Pie, p: PiePaint) {
  const n = regions.length;
  const span = (Math.PI * 2) / n;
  const start = Math.PI / 2 - span / 2;
  const at = (i: number) => regions[((i % n) + n) % n];
  const angle = (i: number) => start + i * span;
  regions.forEach((region, i) => {
    if (region.state === "done") p.eaten(angle(i) + span / 2);
  });
  const order = regions
    .map((_, i) => i)
    .sort((a, b) => Math.sin(angle(a) + span / 2) - Math.sin(angle(b) + span / 2));
  const top = g.base - g.h;
  for (const i of order) {
    const region = regions[i];
    if (region.state === "done") continue;
    const a0 = angle(i),
      a1 = a0 + span;
    // 切り口はこちらを向いているときだけ見える（左半分は始まりの辺、右半分は終わりの辺）。
    if (n > 1 && at(i - 1).state === "done" && Math.cos(a0) < 0) p.face(a0);
    if (n > 1 && at(i + 1).state === "done" && Math.cos(a1) > 0) p.face(a1);
    const s0 = ((a0 % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    for (const [lo, hi] of [
      [0, Math.PI],
      [Math.PI * 2, Math.PI * 3],
    ]) {
      const s = Math.max(s0, lo),
        e = Math.min(s0 + span, hi);
      if (e > s) p.band(s, e);
    }
    p.top(a0, a1);
    // 1階層目の子が変わるところに切れ目を入れる。
    const prev = at(i - 1);
    if (n > 1 && prev.group !== region.group && prev.state !== "done") {
      c.strokeStyle = "#00000022";
      c.lineWidth = 1.6;
      c.beginPath();
      c.moveTo(0, top);
      c.lineTo(g.r * Math.cos(a0), top + g.r * g.k * Math.sin(a0));
      c.stroke();
    }
    p.deco(a0 + span / 2, region, i);
    if (region.state === "active" && region.last) p.bitten(a0 + span / 2);
  }
}
/** 側面の帯（上の縁 s→e と下の縁 e→s で囲む）。 */
function bandPath(c: Ctx, g: Pie, s: number, e: number) {
  const top = g.base - g.h,
    rb = g.r * g.bottom;
  c.beginPath();
  c.ellipse(0, top, g.r, g.r * g.k, 0, s, e);
  c.lineTo(rb * Math.cos(e), g.base + rb * g.k * Math.sin(e));
  c.ellipse(0, g.base, rb, rb * g.k, 0, e, s, true);
  c.closePath();
}
function sectorPath(c: Ctx, cy: number, r: number, k: number, a0: number, a1: number) {
  c.beginPath();
  c.moveTo(0, cy);
  c.ellipse(0, cy, r, r * k, 0, a0, a1);
  c.closePath();
}

/** ホールケーキ。皿の上のいちごのショートケーキを、扇に切り分けて食べていく。 */
const CAKE: Pie = { r: 86, k: 0.42, h: 50, base: 14, bottom: 1 };
function wholecake(c: Ctx, groups: BitState[][]) {
  const regions = sweetRegions(groups, ...REGIONS.wholecake);
  const { r, k, h, base } = CAKE;
  const top = base - h;
  const whole = regions.every((region) => region.state !== "done");
  oval(c, 6, base + 12, r + 24, (r + 24) * k + 3, "#85532230");
  oval(c, 0, base + 5, r + 17, (r + 17) * k, "#d6cdbd");
  oval(c, 0, base + 3, r + 15, (r + 15) * k - 1, "#f8f5ef");
  const side = c.createLinearGradient(-r, 0, r, 0);
  side.addColorStop(0, "#e6d4bb");
  side.addColorStop(0.4, CREAM);
  side.addColorStop(0.75, "#fff5e6");
  side.addColorStop(1, "#dfc9aa");
  pie(c, regions, CAKE, {
    face(a) {
      const bx = r * Math.cos(a),
        by = base + r * k * Math.sin(a);
      cutFace(c, 0, base, bx, by, h, 2);
      // 外側のクリーム
      c.beginPath();
      c.moveTo(bx * 0.93, base + (by - base) * 0.93);
      c.lineTo(bx, by);
      c.lineTo(bx, by - h);
      c.lineTo(bx * 0.93, base + (by - base) * 0.93 - h);
      c.closePath();
      c.fillStyle = CREAM;
      c.fill();
    },
    band(s, e) {
      bandPath(c, CAKE, s, e);
      c.fillStyle = side;
      c.fill();
      // 下の縁の絞り
      for (let a = Math.ceil(s / 0.24) * 0.24; a < e; a += 0.24)
        oval(c, r * Math.cos(a), base + r * k * Math.sin(a) - 2, 5, 3.2, a % 0.48 < 0.24 ? CREAM : "#f6ead8");
    },
    top(a0, a1) {
      sectorPath(c, top, r, k, a0, a1);
      c.fillStyle = CREAM;
      c.fill();
    },
    deco(mid) {
      const x = Math.cos(mid),
        y = Math.sin(mid);
      rosette(c, r * 0.88 * x, top + r * 0.88 * k * y, 1.1);
      strawberry(c, r * 0.66 * x, top + r * 0.66 * k * y - 2, 1.2);
    },
    bitten(mid) {
      bite(c, r * 0.9 * Math.cos(mid), top + r * 0.9 * k * Math.sin(mid), 7, SPONGE);
    },
    eaten(mid) {
      crumbs(c, r * 0.6 * Math.cos(mid), base + r * 0.6 * k * Math.sin(mid), BAKED);
    },
  });
  if (whole) {
    // 切る前は真ん中にチョコの札
    c.save();
    c.translate(0, top - 2);
    paint(c, "M-17 -5 Q-17 -10 -12 -10 H12 Q17 -10 17 -5 V3 Q17 8 12 8 H-12 Q-17 8 -17 3 Z", "#6b341f");
    paint(c, "M-15 -5 Q-15 -8 -11 -8 H11 Q15 -8 15 -5 V-3 H-15 Z", "#8a4a2e");
    c.strokeStyle = "#fff6e0";
    c.lineWidth = 1.4;
    c.beginPath();
    c.moveTo(-9, 1);
    c.quadraticCurveTo(-4, -4, 0, 1);
    c.quadraticCurveTo(4, 5, 9, -1);
    c.stroke();
    c.restore();
  }
}

/** スイカ。半分に切った大玉を、扇に切り分けて食べていく。 */
// ホールケーキ（皿を含めて半径100ほど）より一回り大きく見えるように、半径112の大玉にする。
const MELON: Pie = { r: 112, k: 0.42, h: 50, base: 8, bottom: 0.8 };
const SEED = "#2b1a14";
function watermelon(c: Ctx, groups: BitState[][]) {
  const regions = sweetRegions(groups, ...REGIONS.watermelon);
  const { r, k, h, base, bottom } = MELON;
  const top = base - h;
  oval(c, 6, base + r * bottom * k + 6, r * 0.98, 15, "#85532233");
  const flesh = c.createRadialGradient(0, top, 0, 0, top, r * 0.9);
  flesh.addColorStop(0, "#f8747b");
  flesh.addColorStop(1, "#df3a47");
  const rindGlow = c.createLinearGradient(-r, 0, r, 0);
  rindGlow.addColorStop(0, "#2f7430");
  rindGlow.addColorStop(0.42, "#4f9e45");
  rindGlow.addColorStop(1, "#2a6a2c");
  const rim = (a: number, rr: number, cy: number) => ({ x: rr * Math.cos(a), y: cy + rr * k * Math.sin(a) });
  pie(c, regions, MELON, {
    face(a) {
      const t0 = rim(a, r, top),
        b0 = rim(a, r * bottom, base);
      c.beginPath();
      c.moveTo(0, top);
      c.lineTo(t0.x, t0.y);
      c.lineTo(b0.x, b0.y);
      c.quadraticCurveTo(b0.x * 0.4, base + 14, 0, base + 10);
      c.closePath();
      c.fillStyle = "#e5434d";
      c.fill();
      c.lineCap = "round";
      c.strokeStyle = "#3c8a3a";
      c.lineWidth = 6;
      c.beginPath();
      c.moveTo(t0.x, t0.y);
      c.lineTo(b0.x, b0.y);
      c.stroke();
      c.strokeStyle = "#eef3d8";
      c.lineWidth = 2.4;
      c.beginPath();
      c.moveTo(t0.x * 0.93, top + (t0.y - top) * 0.93 + 2);
      c.lineTo(b0.x * 0.9, base + (b0.y - base) * 0.9 - 3);
      c.stroke();
      oval(c, t0.x * 0.45, top + (t0.y - top) * 0.45 + 13, 1.3, 2.2, SEED, 0.4);
      oval(c, t0.x * 0.7, top + (t0.y - top) * 0.7 + 22, 1.3, 2.2, SEED, 0.4);
    },
    band(s, e) {
      bandPath(c, MELON, s, e);
      c.fillStyle = rindGlow;
      c.fill();
      // 縞（地面に固定した角度に引く。切り分けても縞は動かない）
      c.strokeStyle = "#1f5a23";
      c.lineWidth = 5;
      c.lineCap = "round";
      const stripe = (Math.PI * 2) / 18;
      for (let a = Math.ceil(s / stripe) * stripe; a < e; a += stripe) {
        const t0 = rim(a, r, top),
          b0 = rim(a, r * bottom, base);
        c.beginPath();
        c.moveTo(t0.x, t0.y + 2);
        c.quadraticCurveTo((t0.x + b0.x) / 2 + 5 * Math.sin(a * 7), (t0.y + b0.y) / 2, b0.x, b0.y - 1);
        c.stroke();
      }
    },
    top(a0, a1) {
      sectorPath(c, top, r, k, a0, a1);
      c.fillStyle = "#3c8a3a";
      c.fill();
      sectorPath(c, top, r * 0.95, k, a0, a1);
      c.fillStyle = "#eef3d8";
      c.fill();
      sectorPath(c, top, r * 0.9, k, a0, a1);
      c.fillStyle = flesh;
      c.fill();
    },
    deco(mid, _region, index) {
      for (const [rr, da] of [
        [0.42, -0.12],
        [0.66, 0.1],
        [0.7, -0.22],
      ]) {
        const a = mid + da * (1 + (index % 3) * 0.2);
        const p = rim(a, r * rr, top);
        oval(c, p.x, p.y, 1.5, 2.5, SEED, a + Math.PI / 2);
        oval(c, p.x - 0.5, p.y - 0.8, 0.5, 0.8, "#7a5a4a");
      }
    },
    bitten(mid) {
      const p = rim(mid, r * 0.84, top);
      bite(c, p.x, p.y, 7.5, "#f9a3a6");
    },
    eaten(mid) {
      const p = rim(mid, r * 0.62 * bottom, base);
      crumbs(c, p.x, p.y, "#e5434d");
    },
  });
}

/** お菓子の家。屋根のビスケットを1枚ずつ運び出していく（区画 = 屋根の一枚）。 */
const HOUSE = { left: -96, right: 12, eave: -30, ground: 62, peak: -42, peakY: -88, dx: 84, dy: -36 };
const ROOF_GRIDS: [number, number][] = [
  [4, 3],
  [5, 3],
  [5, 4],
  [6, 4],
];
function candyhouse(c: Ctx, groups: BitState[][]) {
  const regions = sweetRegions(groups, ...REGIONS.candyhouse);
  const n = regions.length;
  const { left, right, eave, ground, peak, peakY, dx, dy } = HOUSE;
  oval(c, 6, ground + 4, 118, 17, "#85532233");
  // 右の壁（奥へ伸びる）
  const sideWall = c.createLinearGradient(right, 0, right + dx, 0);
  sideWall.addColorStop(0, "#a85f2a");
  sideWall.addColorStop(1, "#8e4f22");
  c.beginPath();
  c.moveTo(right, eave);
  c.lineTo(right + dx, eave + dy);
  c.lineTo(right + dx, ground + dy);
  c.lineTo(right, ground);
  c.closePath();
  c.fillStyle = sideWall;
  c.fill();
  c.save();
  c.transform(1, dy / dx, 0, 1, right, 0);
  for (const [wx, color] of [
    [14, "#7cc6e8"],
    [50, "#f6c445"],
  ] as const) {
    c.fillStyle = CREAM;
    c.fillRect(wx - 2.5, -8.5, 25, 29);
    c.fillStyle = color;
    c.fillRect(wx, -6, 20, 24);
    c.fillStyle = CREAM;
    c.fillRect(wx + 9, -6, 2, 24);
    c.fillRect(wx, 4.5, 20, 2);
  }
  c.strokeStyle = CREAM;
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(0, -24);
  for (let x = 7; x <= dx; x += 7) c.quadraticCurveTo(x - 3.5, -20, x, -24);
  c.stroke();
  c.restore();
  // 正面の壁（切妻）
  const wall = c.createLinearGradient(0, peakY, 0, ground);
  wall.addColorStop(0, "#d48c4a");
  wall.addColorStop(1, "#b56b31");
  c.beginPath();
  c.moveTo(left, eave);
  c.lineTo(peak, peakY);
  c.lineTo(right, eave);
  c.lineTo(right, ground);
  c.lineTo(left, ground);
  c.closePath();
  c.fillStyle = wall;
  c.fill();
  // 扉・窓・杖のキャンディー
  paint(c, "M-60 62 V24 A16 16 0 0 1 -28 24 V62 Z", "#f7ecd8");
  paint(c, "M-57 62 V24 A13 13 0 0 1 -31 24 V62 Z", "#6a3820");
  paint(c, "M-53 58 V27 A9 9 0 0 1 -45.5 19 V58 Z", "#7d4428");
  paint(c, "M-42.5 58 V19 A9 9 0 0 1 -35 27 V58 Z", "#7d4428");
  oval(c, -35, 42, 2.6, 2.6, "#ff7fb0");
  oval(c, peak, -50, 14, 14, CREAM);
  oval(c, peak, -50, 11, 11, "#ffd76a");
  c.fillStyle = CREAM;
  c.fillRect(peak - 1, -61, 2, 22);
  c.fillRect(peak - 11, -51, 22, 2);
  for (const wx of [-90, -16]) {
    c.fillStyle = CREAM;
    c.fillRect(wx - 2, -2, 22, 24);
    c.fillStyle = wx < 0 ? "#f39ac0" : "#9fd977";
    c.fillRect(wx, 0, 18, 20);
    c.fillStyle = CREAM;
    c.fillRect(wx + 8, 0, 2, 20);
  }
  c.lineCap = "round";
  c.strokeStyle = CREAM;
  c.lineWidth = 5;
  c.beginPath();
  c.moveTo(-70, 62);
  c.lineTo(-70, 16);
  c.quadraticCurveTo(-70, 6, -63, 6);
  c.quadraticCurveTo(-56, 6, -56, 14);
  c.stroke();
  c.setLineDash([4, 5]);
  c.strokeStyle = "#e23b4a";
  c.stroke();
  c.setLineDash([]);
  // 角と足もとのアイシング
  c.strokeStyle = CREAM;
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(right, eave + 4);
  c.lineTo(right, ground - 2);
  c.stroke();
  c.lineWidth = 2.4;
  c.beginPath();
  c.moveTo(left, ground - 4);
  for (let x = left + 8; x <= right + dx; x += 8) {
    const y = x <= right ? ground - 4 : ground - 4 + ((x - right) * dy) / dx;
    c.quadraticCurveTo(x - 4, y + 4, x, y);
  }
  c.stroke();
  // 屋根（右の面）。下地の板の上にビスケットを並べる。
  const lerp = (a: { x: number; y: number }, b: { x: number; y: number }, t: number) => ({
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
  });
  const p0 = { x: peak, y: peakY },
    e0 = { x: right, y: eave };
  const over = (p: { x: number; y: number }, from: { x: number; y: number }, t: number) => ({
    x: p.x + (p.x - from.x) * t,
    y: p.y + (p.y - from.y) * t,
  });
  const ridgeFront = { x: p0.x - dx * 0.06, y: p0.y - dy * 0.06 };
  const ridgeBack = { x: p0.x + dx * 1.04, y: p0.y + dy * 1.04 };
  const eaveFront = over({ x: e0.x - dx * 0.06, y: e0.y - dy * 0.06 }, { x: p0.x - dx * 0.06, y: p0.y - dy * 0.06 }, 0.16);
  const eaveBack = over({ x: e0.x + dx * 1.04, y: e0.y + dy * 1.04 }, { x: p0.x + dx * 1.04, y: p0.y + dy * 1.04 }, 0.16);
  const at = (u: number, v: number) => lerp(lerp(ridgeFront, ridgeBack, u), lerp(eaveFront, eaveBack, u), v);
  c.beginPath();
  c.moveTo(ridgeFront.x, ridgeFront.y);
  c.lineTo(ridgeBack.x, ridgeBack.y);
  c.lineTo(eaveBack.x, eaveBack.y);
  c.lineTo(eaveFront.x, eaveFront.y);
  c.closePath();
  c.fillStyle = "#5e3820";
  c.fill();
  const [cols, rows] = ROOF_GRIDS.find(([a, b]) => a * b >= n) ?? ROOF_GRIDS[ROOF_GRIDS.length - 1];
  const tiles = cols * rows;
  const owner: number[] = [];
  for (let i = 0; i < n; i++) {
    const count = Math.floor(tiles / n) + (i < tiles % n ? 1 : 0);
    for (let k = 0; k < count; k++) owner.push(i);
  }
  const lastTile = new Map<number, number>();
  owner.forEach((region, tile) => lastTile.set(region, tile));
  for (let row = 0; row < rows; row++)
    for (let col = 0; col < cols; col++) {
      const tile = col * rows + row;
      const region = regions[owner[tile] ?? n - 1];
      const u0 = col / cols + 0.04 / cols,
        u1 = (col + 1) / cols - 0.04 / cols,
        v0 = row / rows + 0.02,
        v1 = (row + 1) / rows + 0.04;
      const a = at(u0, v0),
        b = at(u1, v0),
        d = at(u1, Math.min(1.02, v1)),
        e = at(u0, Math.min(1.02, v1));
      if (region.state === "done") {
        crumbs(c, (a.x + d.x) / 2, (a.y + d.y) / 2, "#b06a32");
        continue;
      }
      c.beginPath();
      c.moveTo(a.x, a.y);
      c.lineTo(b.x, b.y);
      c.lineTo(d.x, d.y);
      c.quadraticCurveTo((d.x + e.x) / 2, (d.y + e.y) / 2 + 3, e.x, e.y);
      c.closePath();
      c.fillStyle = region.group % 2 ? "#cf8442" : "#dc9450";
      c.fill();
      c.strokeStyle = "#f2b673";
      c.lineWidth = 1.4;
      c.beginPath();
      c.moveTo(a.x + (b.x - a.x) * 0.12, a.y + (b.y - a.y) * 0.12 + 2);
      c.lineTo(a.x + (b.x - a.x) * 0.88, a.y + (b.y - a.y) * 0.88 + 2);
      c.stroke();
      if (region.state === "active" && region.last && lastTile.get(owner[tile]) === tile)
        bite(c, (a.x + d.x) / 2 + 3, (a.y + d.y) / 2 - 2, 5, "#5e3820");
    }
  // 屋根の縁（破風）とアイシング
  const leftEave = { x: 2 * p0.x - eaveFront.x, y: eaveFront.y };
  for (const end of [eaveFront, leftEave]) {
    c.beginPath();
    c.moveTo(ridgeFront.x, ridgeFront.y);
    c.lineTo(end.x, end.y);
    c.lineTo(end.x, end.y + 7);
    c.lineTo(ridgeFront.x, ridgeFront.y + 7);
    c.closePath();
    c.fillStyle = "#b9702f";
    c.fill();
    c.strokeStyle = CREAM;
    c.lineWidth = 2.6;
    c.beginPath();
    const steps = 9;
    c.moveTo(ridgeFront.x, ridgeFront.y + 7);
    for (let i = 1; i <= steps; i++) {
      const p = lerp({ x: ridgeFront.x, y: ridgeFront.y + 7 }, { x: end.x, y: end.y + 7 }, i / steps);
      const q = lerp({ x: ridgeFront.x, y: ridgeFront.y + 7 }, { x: end.x, y: end.y + 7 }, (i - 0.5) / steps);
      c.quadraticCurveTo(q.x, q.y + 6, p.x, p.y);
    }
    c.stroke();
  }
  // 棟のガムドロップ
  ["#e84a5f", "#4fb3e8", "#f5c542", "#7bc96f"].forEach((color, i) => {
    const p = lerp(ridgeFront, ridgeBack, 0.14 + i * 0.25);
    oval(c, p.x, p.y - 1, 6, 5, color);
    oval(c, p.x - 1.6, p.y - 3, 1.8, 1.3, "#ffffffaa");
  });
}

const BIG: Partial<Record<SweetKind, (c: Ctx, groups: BitState[][]) => void>> = {
  rollcake,
  wholecake,
  watermelon,
  candyhouse,
};

/** 手持ちの欄の小さな絵。地面と同じ絵を縮めて描く（割る前・手つかずの姿）。 */
export function drawSweetIcon(c: Ctx, kind: SweetKind) {
  const draw = BIG[kind];
  if (draw) draw(c, [["open"]]);
}

/**
 * 遠景用。数百個のお菓子を毎フレーム描くので、形と残り具合だけを数回の塗りで描く。
 * 板チョコは列ごとの残りの長さ、キャンディーは残りの扇、角砂糖は残りの粒数で欠け方を残す。
 */
export function drawSweetFar(c: Ctx, food: Food) {
  const groups = food.bits?.groups ?? [["open"]];
  const left = (g: BitState[]) => g.filter((s) => s !== "done").length;
  const total = groups.reduce((s, g) => s + g.length, 0) || 1;
  const remain = groups.reduce((s, g) => s + left(g), 0);
  if (!remain) return;
  // 外形は近くで見たときと同じ。残っている割合だけ塗る。
  const share = remain / total;
  if (food.kind === "rollcake") {
    const { left: l, right, r, base, cap } = ROLL;
    const end = l + (right - l) * share;
    c.fillStyle = "#dca35b";
    c.fillRect(l, base - r * 2, end - l, r * 2);
    oval(c, l, base - r, r * cap, r, "#dca35b");
    oval(c, end, base - r, r * cap, r, SPONGE);
    oval(c, end, base - r, r * cap * 0.5, r * 0.5, CREAM);
    return;
  }
  if (food.kind === "wholecake" || food.kind === "watermelon") {
    const g = food.kind === "wholecake" ? CAKE : MELON;
    c.fillStyle = food.kind === "wholecake" ? CREAM_SHADE : "#3c8a3a";
    c.fillRect(-g.r, g.base - g.h, g.r * 2, g.h);
    c.fillStyle = food.kind === "wholecake" ? CREAM : "#e5434d";
    sectorPath(c, g.base - g.h, g.r, g.k, Math.PI / 2, Math.PI / 2 + Math.PI * 2 * share);
    c.fill();
    return;
  }
  if (food.kind === "candyhouse") {
    const { left: l, right, eave, ground, peak, peakY } = HOUSE;
    c.fillStyle = "#b56b31";
    c.fillRect(l, eave, right + HOUSE.dx - l, ground - eave);
    c.fillStyle = "#d48c4a";
    c.beginPath();
    c.moveTo(l, eave);
    c.lineTo(peak, peakY);
    c.lineTo(l + (right + HOUSE.dx - l) * share, peakY);
    c.lineTo(l + (right + HOUSE.dx - l) * share, eave);
    c.closePath();
    c.fill();
    return;
  }
  if (food.kind === "chocolate") {
    const w = BAR.w + 30,
      h = BAR.h * 0.72;
    c.fillStyle = "#87452f";
    c.fillRect(-w / 2, -14 - h / 2, w * share, h);
    return;
  }
  if (food.kind === "bonbon") {
    c.fillStyle = "#f39820";
    c.beginPath();
    c.moveTo(0, -12);
    c.arc(0, -12, 36, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * share);
    c.closePath();
    c.fill();
    return;
  }
  if (food.kind === "crumb") {
    c.fillStyle = "#8a4a2e";
    c.fillRect(-9, -11, 18, 11);
    return;
  }
  const side = 44 * Math.sqrt(share);
  c.fillStyle = "#fff6d9";
  c.fillRect(-side / 2, -side - 2, side, side);
}

export function drawSweet(c: Ctx, food: Food, t: number) {
  const groups = food.bits?.groups ?? [["open"]];
  if (food.kind === "crumb") {
    const state = groups[0]?.[0] ?? "open";
    if (state === "done") crumbs(c, 0, 0, "#82432d");
    else {
      oval(c, 2, 4, 20, 4, "#85532230");
      c.save();
      c.scale(1.9, 1.9);
      if (state === "active") c.rotate(Math.sin(t * 6) * 0.05);
      candy(c, "crumb", 0, false);
      c.restore();
    }
    return;
  }
  const big = BIG[food.kind as SweetKind];
  if (big) big(c, groups);
  else if (food.kind === "chocolate") chocolate(c, groups);
  else if (food.kind === "bonbon") bonbon(c, groups, t);
  else sugarPile(c, groups, t);
}
