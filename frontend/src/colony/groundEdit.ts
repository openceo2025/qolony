// 巣の外の地面を編集するときの決まり（純粋関数）。エリアの枠・お菓子の置き場所・チョークの線。
// サーバー側の最終判定は backend/app/tms_core/domain/colony.py の layout_problem。数値はそちらとそろえる。
import type { Box, Point } from "./model";
import type { ColonyPolicy } from "../types";

/** エリアをそろえる格子の目（ワールド座標）。 */
export const GRID = 50;
/** domain/colony.py の AREA_MIN_W / AREA_MIN_H と同じ。お菓子を1つ置ける広さ。 */
export const AREA_MIN = { w: 300, h: 260 };
/** domain/colony.py の NEST_ZONE と同じ。巣の入口のまわりにはエリアを置かない。 */
export const NEST_ZONE: Box = { x: -230, y: 18 - 150, w: 460, h: 300 };
/** お菓子の中心をエリアの縁から離しておく幅。描いたお菓子が枠からはみ出さないように。 */
export const EDGE_GAP = 46;

export const snap = (v: number) => Math.round(v / GRID) * GRID;
const snapDown = (v: number) => Math.floor(v / GRID) * GRID;
const snapUp = (v: number) => Math.ceil(v / GRID) * GRID;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export function boxesOverlap(a: Box, b: Box) {
  // 辺が接するだけなら重なりにしない（格子にそろえて隣に並べられるように）。
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function inside(box: Box, p: Point) {
  return p.x >= box.x && p.x <= box.x + box.w && p.y >= box.y && p.y <= box.y + box.h;
}

/** お菓子の中心を、エリアの縁から少し内側に収める。 */
export function clampInto(box: Box, p: Point, gap = EDGE_GAP): Point {
  const gx = Math.min(gap, box.w / 2),
    gy = Math.min(gap, box.h / 2);
  return { x: clamp(p.x, box.x + gx, box.x + box.w - gx), y: clamp(p.y, box.y + gy, box.y + box.h - gy) };
}

/** ドラッグした2点から、格子にそろえた枠を作る。 */
export function boxFromDrag(a: Point, b: Point): Box {
  const x1 = snap(Math.min(a.x, b.x)),
    y1 = snap(Math.min(a.y, b.y));
  const x2 = snap(Math.max(a.x, b.x)),
    y2 = snap(Math.max(a.y, b.y));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** 置けない理由。置けるなら null。利用者にそのまま見せる文。 */
export function areaProblem(box: Box, others: Box[]): string | null {
  if (box.w < AREA_MIN.w || box.h < AREA_MIN.h) return "エリアはお菓子を1つ置ける広さより小さくできません";
  if (boxesOverlap(box, NEST_ZONE)) return "巣の入口のまわりにはエリアを置けません";
  if (others.some((other) => boxesOverlap(box, other))) return "ほかのエリアと重なります。重ならない場所にしてください";
  return null;
}

export type Handle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** 枠のどこをつかんだか。角と辺は大きさを変える、内側は動かす、外は null。 */
export function grabAt(box: Box, p: Point, reach: number): Handle | "move" | null {
  if (p.x < box.x - reach || p.x > box.x + box.w + reach || p.y < box.y - reach || p.y > box.y + box.h + reach)
    return null;
  const v = Math.abs(p.y - box.y) <= reach ? "n" : Math.abs(p.y - (box.y + box.h)) <= reach ? "s" : "";
  const h = Math.abs(p.x - box.x) <= reach ? "w" : Math.abs(p.x - (box.x + box.w)) <= reach ? "e" : "";
  if (v || h) return (v + h) as Handle;
  return inside(box, p) ? "move" : null;
}

export function moveBox(box: Box, delta: Point): Box {
  return { x: snap(box.x + delta.x), y: snap(box.y + delta.y), w: box.w, h: box.h };
}

/**
 * 大きさを変える。広げるのはいつでもできる。縮めるのは、まだ食べ終えていないお菓子の範囲（contents）と
 * 最小の広さまで。そこで止めたときは blocked に理由を返し、画面ですぐに知らせる（2026-11-28 社長要望）。
 */
export function resizeBox(
  box: Box,
  handle: Handle,
  delta: Point,
  contents: Box | null,
): { box: Box; blocked: "contents" | "min" | null } {
  let left = box.x,
    right = box.x + box.w,
    top = box.y,
    bottom = box.y + box.h;
  if (handle.includes("w")) left = snap(left + delta.x);
  if (handle.includes("e")) right = snap(right + delta.x);
  if (handle.includes("n")) top = snap(top + delta.y);
  if (handle.includes("s")) bottom = snap(bottom + delta.y);
  let blocked: "contents" | "min" | null = null;
  if (contents) {
    if (handle.includes("w") && left > contents.x) {
      left = snapDown(contents.x);
      blocked = "contents";
    }
    if (handle.includes("e") && right < contents.x + contents.w) {
      right = snapUp(contents.x + contents.w);
      blocked = "contents";
    }
    if (handle.includes("n") && top > contents.y) {
      top = snapDown(contents.y);
      blocked = "contents";
    }
    if (handle.includes("s") && bottom < contents.y + contents.h) {
      bottom = snapUp(contents.y + contents.h);
      blocked = "contents";
    }
  }
  const minW = snapUp(AREA_MIN.w),
    minH = snapUp(AREA_MIN.h);
  if (right - left < minW) {
    if (handle.includes("w")) left = right - minW;
    else right = left + minW;
    blocked = blocked ?? "min";
  }
  if (bottom - top < minH) {
    if (handle.includes("n")) top = bottom - minH;
    else bottom = top + minH;
    blocked = blocked ?? "min";
  }
  return { box: { x: left, y: top, w: right - left, h: bottom - top }, blocked };
}

/** 手書きの線を間引く（Ramer–Douglas–Peucker）。サーバーは400点までしか受け取らない。 */
export function simplifyStroke(points: Point[], tolerance: number, limit = 400): Point[] {
  if (points.length <= 2) return points.slice();
  const keep = new Array<boolean>(points.length).fill(false);
  keep[0] = keep[points.length - 1] = true;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    let worst = -1,
      far = 0;
    for (let i = a + 1; i < b; i++) {
      const d = distanceToSegment(points[i], points[a], points[b]);
      if (d > far) {
        far = d;
        worst = i;
      }
    }
    if (worst >= 0 && far > tolerance) {
      keep[worst] = true;
      stack.push([a, worst], [worst, b]);
    }
  }
  const out = points.filter((_, i) => keep[i]);
  return out.length > limit ? simplifyStroke(out, tolerance * 1.6, limit) : out;
}

function distanceToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x,
    dy = b.y - a.y;
  const t = clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

/** 線までの距離（チョークの線をクリックして消すときの当たり判定）。 */
export function distanceToPolyline(p: Point, points: Point[]) {
  if (!points.length) return Infinity;
  if (points.length === 1) return Math.hypot(p.x - points[0].x, p.y - points[0].y);
  let best = Infinity;
  for (let i = 1; i < points.length; i++) best = Math.min(best, distanceToSegment(p, points[i - 1], points[i]));
  return best;
}

/**
 * 消しゴムがこの線や字に触れたか（2026-12-15 社長指摘「地面のチョークや文字を消せるようにして」）。
 * reach = 消しゴムの半径（ワールド座標）。字の幅は描いた字を測って渡す（textWidth、size は字の大きさ）。
 * 字の箱は描くときと同じ: 横は X を中心に幅いっぱい、縦は基準線 Y の少し下から字の高さまで。
 */
export function policyTouched(
  policy: Pick<ColonyPolicy, "Kind" | "Text" | "X" | "Y" | "Size" | "Points">,
  p: Point,
  reach: number,
  textWidth: (text: string, size: number) => number,
) {
  if (policy.Kind === "line") {
    const line = policy.Points.map(([x, y]) => ({ x, y }));
    return distanceToPolyline(p, line) <= 3.5 * policy.Size + reach;
  }
  if (!policy.Text) return false;
  const size = 46 * policy.Size;
  const half = textWidth(policy.Text, size) / 2;
  return (
    p.x >= policy.X - half - reach &&
    p.x <= policy.X + half + reach &&
    p.y >= policy.Y - size - reach &&
    p.y <= policy.Y + size * 0.2 + reach
  );
}

/** 消しゴムで消したあとに出す一言。「線を2本と字を1つ消しました」。 */
export function erasedMessage(policies: Pick<ColonyPolicy, "Kind">[]) {
  const lines = policies.filter((p) => p.Kind === "line").length;
  const words = policies.length - lines;
  const parts = [lines ? `線を${lines}本` : "", words ? `字を${words}つ` : ""].filter(Boolean);
  return parts.length ? `${parts.join("と")}消しました` : "消せる線や字がありませんでした";
}

export function strokeLength(points: Point[]) {
  let total = 0;
  for (let i = 1; i < points.length; i++) total += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
  return total;
}
