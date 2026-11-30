import { candy, oval, paint } from "./art";
import type { Food } from "./model";
import { BAR, chocolateSquares, type BitState } from "./liveModel";

// 実タスクのお菓子。PoC の絵柄（art.ts）のまま、割れ方と欠け方だけを足す。
// 大きさは種類ごとにいつも同じ（2026-11-28 社長指摘: 割る前の板チョコが小さすぎた）。
// 最初は大きな1つのまま。割る（子タスクを作る）と同じ大きさの中に割れ目が入り、
// 運び去られた（完了した）かけらの分だけ欠けていく。欠けた所には小さなくずだけ残す。
// - 板チョコ: 4×3 の升の1枚。1階層目の子ごとに割れ、その下の末端ごとに升を分ける。
// - 包みキャンディー: 手つかずで割っていない間は包まれている。割るか食べ始めると包みがほどけ、扇（子）と輪（孫）が見える。
// - 角砂糖: 大きな1粒。割ると同じ大きさの中で小さな粒に分かれる。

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
  if (food.kind === "chocolate") chocolate(c, groups);
  else if (food.kind === "bonbon") bonbon(c, groups, t);
  else sugarPile(c, groups, t);
}
