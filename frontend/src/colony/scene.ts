import { ant, artSize, candy, emblem, makeSoil, nestBack, nestLip, seeded, stone, tuft } from "./art";
import {
  clamp,
  deadline,
  distance,
  districts,
  extent,
  fieldCrew,
  isRounded,
  nest,
  positionAt,
  roles,
} from "./model";
import { landscape } from "./landscape";
import type { Accessory, AreaFrame, Box, CrewAnt, Food, Mark, Point, World } from "./model";
import { mapAnnotations, roamingProfiles, type AntAnchor } from "./annotations";
import { drawSweet, drawSweetFar } from "./sweetArt";
import { carryPose, sweetEdgeGap, sweetFrame } from "./liveModel";
import { roleAccessory } from "./nestModel";
import {
  GRID,
  areaProblem,
  boxFromDrag,
  clampInto,
  distanceToPolyline,
  grabAt,
  inside,
  moveBox,
  policyTouched,
  resizeBox,
  simplifyStroke,
  strokeLength,
  type Handle,
} from "./groundEdit";
import type { ColonyPolicy, ColonyRole } from "../types";
import type { RosterAnt } from "./crewRules";

/** これより引いて見ているときは、アリを点、お菓子を簡単な形で描く（会社規模で重くしないため）。 */
const farScale = 0.42;
/**
 * これより寄ると、アリの足元に名前を出す（画面上の倍率 = base × z）。
 * 巣の中の PERSON_ZOOM（アリの名前が出る倍率）と同じ。課長目線（100%）ではもう名前が読める。
 * アリをつかめるのは、もう少し引いた GRAB_ZOOM から（お菓子と同じ）。
 */
export const NAME_ZOOM = 0.75;
/** アリをつかめる距離（地面の座標）。 */
const ANT_REACH = 20;
/** アリの体の上（ANT_REACH に対する割合）。ここを押したら、下にお菓子があってもアリをつかむ。 */
const ANT_BODY = 0.8;
/** お菓子とアリをつかめる倍率（base × z）。これより引くと、押してドラッグは地図を動かすだけ。 */
const GRAB_ZOOM = 0.55;
/** アリやお菓子を持ったまま、画面の端からこの幅（px）に入ると地図を送る。 */
const EDGE_ZONE = 56;
/** 端の奥（画面の外）まで持っていったときの送る速さ（画面上の px/秒）。 */
const EDGE_SPEED = 1100;
/** 落とせるお菓子の手がかり。ok = 落とすと担当になる、text = 離す前に出す一言（断るときは理由）。 */
export interface AntTarget {
  ok: boolean;
  text: string;
}
const crewDoing: Record<CrewAnt["mode"], string> = {
  eat: "食べている（着手中）",
  wait: "次のかけらの前で待機",
  carry: "完了したかけらを運搬",
};

/**
 * chalk = 方針を書く（ドラッグで線・クリックで文字）、eraser = チョークの線や字をこすって消す（2026-12-15 社長指摘）、
 * area = エリアを作る・動かす・大きさを変える。
 */
export type GroundTool = "chalk" | "eraser" | "area" | null;

export interface SceneState {
  world: World;
  selected: string | null;
  actor: string;
  tool: GroundTool;
  /** PoC 画面（colony.html）でクリックして打つ線の途中の点。実タスクの画面では使わない。 */
  draft?: Point[];
  /** 選んだお菓子に書き換えられる吹き出しを出している。読むだけの吹き出しは重ねない。 */
  hideFoodNotes?: boolean;
  /** 利用者ID → 巣の役職。アリの飾り（葉巻・ネクタイ・ヘルメット）に使う。 */
  roles?: Record<string, ColonyRole>;
  /** 利用者ID → 所属チームの紋章。寄ったときだけアリの頭上に出す。 */
  emblems?: Map<string, string[]>;
  /** 社長が地面にチョークで書いた方針。見えるだけ。 */
  policies?: ColonyPolicy[];
  /** 在籍者全員。巣の入口のまわりに1匹ずつ立ち、つかんでお菓子へ運ぶと担当になる（2026-12-08）。 */
  roster?: RosterAnt[];
  /** エリア編集で選んでいるエリア（Delete で消す対象）。 */
  editingArea?: string | null;
}
interface Callbacks {
  pick(p: Point, food: string | null): void;
  zoom(z: number): void;
  /** 巣の入口をクリックした。 */
  enterNest?(): void;
  /** このアリをつかめない理由。つかめるなら null。from = アリがいるお菓子（巣のまわりなら null）。 */
  antRefusal?(owner: string, from: string | null): string | null;
  /** つかんだアリを、どのお菓子に落とせるか。つかんだ瞬間に1回だけ求める。 */
  antTargets?(owner: string, from: string | null): Map<string, AntTarget>;
  /** アリを離した。to = 落としたお菓子（お菓子の外なら null = 外す）。 */
  dropAnt?(owner: string, from: string | null, to: string | null): void;
  /** このお菓子をつかんで動かせるか。 */
  canDragSweet?(id: string): boolean;
  /** お菓子を動かした。to は新しい置き場所（エリアの内側に収めてある）。 */
  moveSweet?(id: string, to: Point): void;
  /** チョークで線を引いた。size はチョークの太さ（方針の Size）。 */
  chalkLine?(points: Point[], size: number): void;
  /** 消しゴムでこすった線や字（方針の ID）。離したときに1回だけまとめて呼ぶ。 */
  erasePolicies?(ids: string[]): void;
  /** エリアを作る・動かす・大きさを変える権限があるか。 */
  canEditAreas?(): boolean;
  /** 地面に新しいエリアの枠を引いた（格子にそろえてある）。 */
  drawArea?(box: Box): void;
  /** エリアを動かした（delta あり）・大きさを変えた（delta なし）。 */
  editArea?(id: string, box: Box, delta: Point | null): void;
  /** エリア編集で枠をつかんだ（そのエリアを選ぶ）・空いた地面をクリックした（null = 選ぶのをやめる）。 */
  pickArea?(id: string | null): void;
  /** その操作ができない理由を、すぐ利用者に知らせる。 */
  notice?(text: string): void;
}

type Grab =
  | { kind: "pan" }
  | { kind: "ant"; owner: string; from: string | null; targets: Map<string, AntTarget> }
  /** つかめないアリをつかもうとした。動かした瞬間に理由を1回だけ出す。 */
  | { kind: "refused"; reason: string; told: boolean }
  | { kind: "sweet"; id: string; base: Point; from: Point; area: AreaFrame | null; size: number }
  | { kind: "stroke"; points: Point[] }
  /** 消しゴムでこすっている。touched = 触れた線や字（離すまで薄く描く）、last = 前の点（速く動かしても間を拾う）。 */
  | { kind: "rub"; touched: Set<string>; last: Point }
  | { kind: "rubber"; from: Point }
  | { kind: "area"; area: AreaFrame; handle: Handle | "move"; from: Point; preview: Box; delta: Point; problem: string | null; clamp: "contents" | "min" | null };

const resizeCursor: Record<Handle, string> = {
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
};
const clampMessage = {
  contents: "お菓子のあるところより小さくはできません。先にお菓子を動かしてください",
  min: "エリアはお菓子を1つ置ける広さより小さくできません",
};
export const zoomLimit = { min: 0.25, max: 3.5 };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
/** 実タスクのお菓子の寸法。PoC の種類（ビスケット・ぐるぐるキャンディー）には無い。 */
const frameOfKind = (kind: string) => (sweetFrame as Record<string, (typeof sweetFrame)[keyof typeof sweetFrame] | undefined>)[kind];
export function zoomAt(camera: Point, anchor: Point, oldZoom: number, newZoom: number): Point {
  const ratio = oldZoom / newZoom;
  return { x: anchor.x + (camera.x - anchor.x) * ratio, y: anchor.y + (camera.y - anchor.y) * ratio };
}
function chalk(
  c: CanvasRenderingContext2D,
  points: Point[],
  closed: boolean,
  color: string,
  smooth: boolean,
  mapAlpha = 0,
  mapScale = 1,
) {
  if (!points.length) return;
  c.save();
  c.lineCap = "round";
  c.lineJoin = "round";
  const path = new Path2D();
  if (smooth && closed) {
    const last = points[points.length - 1];
    path.moveTo((last.x + points[0].x) / 2, (last.y + points[0].y) / 2);
    points.forEach((p, i) => {
      const next = points[(i + 1) % points.length];
      path.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
    });
  } else {
    path.moveTo(points[0].x, points[0].y);
    points.slice(1).forEach((p) => path.lineTo(p.x, p.y));
  }
  if (closed) path.closePath();
  if (closed && mapAlpha > 0) {
    c.fillStyle = color;
    c.globalAlpha = mapAlpha * 0.15;
    c.fill(path);
  }
  c.strokeStyle = color;
  c.lineWidth = 3.2 + (mapAlpha * 1.5) / mapScale;
  c.globalAlpha = 0.55 + mapAlpha * 0.25;
  c.stroke(path);
  c.setLineDash([1, 2, 4, 1, 2, 3]);
  c.lineWidth = 1.2;
  c.globalAlpha = 0.95;
  c.translate(0.7, -0.8);
  c.stroke(path);
  c.restore();
}
function pill(c: CanvasRenderingContext2D, txt: string, x: number, y: number, warning: boolean) {
  c.font = 'bold 10px "Yu Gothic UI",sans-serif';
  const w = c.measureText(txt).width + 16;
  c.fillStyle = warning ? "#863e29" : "#fff5dce8";
  c.beginPath();
  c.roundRect(x - w / 2, y - 13, w, 18, 9);
  c.fill();
  c.textAlign = "center";
  c.fillStyle = warning ? "#fff2d8" : "#593c30";
  c.fillText(txt, x, y);
}
const fixtures = [
  [-525, -260, 0.92, 1],
  [-484, -237, 0.55, 0],
  [518, 276, 1.05, 1],
  [578, 264, 0.9, 0],
  [-477, 345, 1, 0],
  [482, -308, 0.75, 0],
  [460, -292, 0.47, 1],
  [-675, -34, 0.9, 0],
  [740, 110, 0.9, 1],
  [-36, -290, 0.6, 1],
  [460, 72, 0.38, 1],
  [-400, 96, 0.44, 1],
  [149, 302, 0.55, 0],
  [-818, -526, 1, 1],
  [780, -500, 1.1, 1],
];
const stones = (() => {
  const r = seeded(420);
  return Array.from({ length: 210 }, () => ({
    x: (r() - 0.5) * 2800,
    y: (r() - 0.5) * 1780,
    s: 0.24 + r() * 0.68,
  }));
})();
const walkers = [
  [-88, 90, 1],
  [-275, -42, 0],
  [175, 94, 2],
  [-165, -145, 1],
  [365, 21, 0],
  [45, -197, 1],
  [489, 172, 1],
  [-538, 36, 0],
];
interface Patrol extends Point {
  id: string;
  radiusX: number;
  radiusY: number;
  angle: number;
  speed: number;
  scale: number;
  accessory: Accessory;
}
const patrols: Patrol[] = walkers.map(([x, y, scarf], i) => ({
  id: roamingProfiles[i],
  x,
  y,
  radiusX: 38,
  radiusY: 9,
  angle: i * 1.4,
  speed: 0.22 + i * 0.012,
  scale: 0.81 + (i % 3) * 0.08,
  accessory: scarf ? "scarf" : "cap",
}));
districts.forEach((d, i) => {
  fieldCrew
    .filter((m) => m.team === d.id)
    .slice(1)
    .forEach((member, j) => {
      patrols.push({
        id: member.id,
        x: d.x + d.radiusX * (j ? 0.35 : -0.36),
        y: d.y + d.radiusY * (j ? 0.14 : -0.2),
        radiusX: 58 + i * 4,
        radiusY: 27,
        speed: 0.21,
        angle: i * 0.84 + j * 2.7,
        scale: 1.06,
        accessory: j ? "scarf" : "cap",
      });
    });
});

export function mountScene(
  canvas: HTMLCanvasElement,
  layer: HTMLDivElement,
  read: () => SceneState,
  cb: Callbacks,
) {
  const c = canvas.getContext("2d")!;
  const annotations = mapAnnotations(layer);
  const soil = makeSoil(c);
  const drawLandscape = landscape();
  const stations: Record<string, Point> = {
    mio: { x: -215, y: 129 },
    ren: { x: 190, y: 145 },
    yui: { x: 341, y: -83 },
    kei: { x: -387, y: -119 },
  };
  for (const member of fieldCrew.filter((member) => member.carrier)) {
    const district = districts.find((d) => d.id === member.team)!;
    stations[member.id] = { x: district.x, y: district.y + 18 };
  }
  const workers: Record<string, Point> = {};
  const phases: Record<string, number> = {};
  function stepPhase(id: string, travel: number, dt: number) {
    // 一歩の長さで位相を進めるので、ゆっくり運ぶときと立ち止まったときに空回りしない。
    phases[id] = ((phases[id] ?? 0) + Math.min(travel * 0.67, dt * 0.015)) % (Math.PI * 2);
    return phases[id];
  }
  let width = 0,
    height = 0,
    dpr = 1,
    base = 1,
    cam = { x: 0, y: 0 },
    goal = { ...cam },
    z = 1,
    target = 1,
    frame = 0,
    last = 0,
    hover: string | null = null;
  let drag: { id: number; start: Point; last: Point; moved: boolean; grab: Grab } | null = null;
  /** 地面の点に合わせて動かす DOM（名前を入れる吹き出しなど）。毎フレーム画面上の位置を渡す。 */
  const trackers = new Set<(project: (p: Point) => Point, zoom: number) => void>();
  let hoverArea: { area: AreaFrame; handle: Handle | "move" } | null = null;
  const heldAnt = () => (drag?.moved && drag.grab.kind === "ant" ? drag.grab : null);
  let active = true;
  /** 直前のフレームで描いたアリ（つかむための当たり判定）。from = いるお菓子（巣のまわりなら null）。 */
  let antSpots: { owner: string; p: Point; from: string | null }[] = [];
  /**
   * 点のいちばん近くにいるアリと、その距離（ANT_REACH で割った 0〜1）。
   * お菓子と同じ倍率（GRAB_ZOOM）からつかめる。名前の札が出る前でも、つかめば指の横に名前を出す。
   */
  function antAt(p: Point) {
    if (base * z < GRAB_ZOOM) return null;
    let best: { owner: string; from: string | null; d: number } | null = null;
    for (const spot of antSpots) {
      const d = Math.hypot(p.x - spot.p.x, p.y - (spot.p.y - 12)) / ANT_REACH;
      if (d < 1 && (!best || d < best.d)) best = { owner: spot.owner, from: spot.from, d };
    }
    return best;
  }
  const nearNest = (p: Point) => Math.hypot((p.x - nest.x) / 62, (p.y - nest.y) / 34) < 1;
  let pointer: Point | null = null,
    lastZoom = -1;
  let screenAim: Point | null = null;
  const toWorld = (p: Point): Point => ({
    x: cam.x + (p.x - width / 2) / (base * z),
    y: cam.y + (p.y - height / 2) / (base * z),
  });
  const local = (e: MouseEvent): Point => {
    const r = canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  function bounds(p: Point): Point {
    const size = read().world.project?.extent ?? extent;
    return { x: clamp(p.x, -size.x, size.x), y: clamp(p.y, -size.y, size.y) };
  }
  function overview() {
    const size = read().world.project?.extent;
    return size && width && height
      ? Math.min(0.27, width / (2 * base * size.x), height / (2 * base * size.y))
      : 0.27;
  }
  function resize() {
    const r = canvas.getBoundingClientRect();
    width = r.width;
    height = r.height;
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    base = Math.max(0.45, Math.min(width / 1190, height / 665));
  }
  /** 点のところにあるお菓子と、中心からの近さ（0 = 中心、1 = 縁）。手前に描いたものを優先する。 */
  function hitTest(p: Point, now: number) {
    const visible = read()
      .world.foods.map((f) => ({ f, p: positionAt(f, now) }))
      .sort((a, b) => b.p.y - a.p.y);
    for (const { f, p: pos } of visible) {
      const d = f.size ?? artSize[f.kind] * (f.piece ? 0.68 : 1);
      const y = pos.y - (f.kind === "lollipop" ? 38 : f.kind === "sugar" && f.since !== null ? 22 : 12);
      const r = Math.hypot((p.x - pos.x) / (d + 9), (p.y - y) / (d * 0.75 + 10));
      if (r < 1) return { id: f.id, d: r };
    }
    return null;
  }
  const hit = (p: Point, now: number) => hitTest(p, now)?.id ?? null;
  /**
   * 押した点でつかむもの。アリはお菓子の上に描くので、アリの体を押したらアリをつかむ。
   * アリの体から少し外れた所では、中心に近い方をつかむ（お菓子の真ん中を押せばお菓子）。
   * アリを押したのにつかめないときは、理由を出すだけで、お菓子ごと動かしはしない（2026-12-10 社長指摘:
   * お菓子のそばのアリを外そうとすると、お菓子ごと動いてしまった）。
   */
  function pickGrab(p: Point): Grab | null {
    const ant = antAt(p);
    const food = base * z >= GRAB_ZOOM ? hitTest(p, Date.now()) : null;
    // antRefusal の null は「つかめる」。?? で既定の文を入れると全部断ってしまう。
    const refusal = !ant ? null : cb.antRefusal ? cb.antRefusal(ant.owner, ant.from) : "このアリは動かせません";
    const sweetOk = !!food && !!cb.canDragSweet?.(food.id);
    let pickAnt = !!ant && (!food || ant.d < ANT_BODY || ant.d < food.d);
    if (!pickAnt && ant && !refusal && food && !sweetOk) pickAnt = true;
    if (pickAnt && ant) {
      if (refusal) return { kind: "refused", reason: refusal, told: false };
      // 落とせるお菓子（targets）は、つかんだとき（down）に求める。カーソルの形を決めるたびには求めない。
      return { kind: "ant", owner: ant.owner, from: ant.from, targets: new Map() };
    }
    if (food && sweetOk) {
      const f = read().world.foods.find((item) => item.id === food.id)!;
      return { kind: "sweet", id: f.id, base: { x: f.x, y: f.y }, from: p, area: areaOfFood(f.id), size: f.size ?? 30 };
    }
    return null;
  }
  function setZoom(factor: number, p?: Point) {
    const next = clamp(target * factor, Math.min(zoomLimit.min, overview()), zoomLimit.max);
    const offset = p ?? { x: width / 2, y: height / 2 };
    const anchor = toWorld(offset);
    // 有理補間した視点でホイール位置のワールド座標を保つ。
    goal = bounds(zoomAt(cam, anchor, z, next));
    target = next;
  }
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    screenAim = local(e);
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? height : 1;
    setZoom(Math.exp(-clamp(e.deltaY * unit, -420, 420) * 0.00165), local(e));
  };
  const areasOf = () => read().world.project?.areas ?? [];
  /** チョークの太さ。書いたときの画面で同じ太さに見えるよう、倍率に合わせる（社長目線で書いた線は太く残る）。 */
  const chalkSize = () => clamp(1 / (base * z), 0.5, 4);
  /** 消しゴムの半径。どの倍率でも画面で同じ大きさ（14px）。 */
  const eraserReach = () => 14 / (base * z);
  /** チョークの字の幅（描くときと同じ書体で測る）。 */
  const chalkTextWidth = (text: string, size: number) => {
    c.save();
    c.font = `700 ${size}px "Yu Mincho","Hiragino Mincho ProN",serif`;
    const w = c.measureText(text).width;
    c.restore();
    return w;
  };
  /** 消しゴムで消して、サーバーの返事を待っている線や字。返事を待たずに地面から消して見せる。 */
  const erasing = new Set<string>();
  /** 点のまわりで消しゴムが触れた線や字を touched に足す。 */
  function rubAt(p: Point, touched: Set<string>) {
    const reach = eraserReach();
    for (const policy of read().policies ?? []) {
      if (touched.has(policy.Id) || erasing.has(policy.Id)) continue;
      if (policyTouched(policy, p, reach, chalkTextWidth)) touched.add(policy.Id);
    }
  }
  /** from から to までこする。速く動かしても間の線を取りこぼさないよう、半径ごとに区切って拾う。 */
  function rubAlong(from: Point, to: Point, touched: Set<string>) {
    const steps = Math.max(1, Math.ceil(distance(from, to) / eraserReach()));
    for (let i = 1; i <= steps; i++)
      rubAt({ x: from.x + ((to.x - from.x) * i) / steps, y: from.y + ((to.y - from.y) * i) / steps }, touched);
  }
  /** 編集モードで、点のところにあるエリアの枠（辺・角・内側）。手前に描いたものを優先する。 */
  function areaGrabAt(p: Point) {
    const reach = 12 / (base * z);
    const list = areasOf();
    for (let i = list.length - 1; i >= 0; i--) {
      const handle = grabAt(list[i].box, p, reach);
      if (handle) return { area: list[i], handle };
    }
    return null;
  }
  const areaOfFood = (id: string) => areasOf().find((a) => a.sweets.some((s) => s.id === id)) ?? null;
  const down = (e: PointerEvent) => {
    if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
    const p = local(e);
    const w = toWorld(p);
    canvas.focus({ preventScroll: true });
    const tool = read().tool;
    let grab: Grab = { kind: "pan" };
    if (e.button === 1 || e.button === 2) {
      // 中ボタンと右ボタンは、どの道具を持っていても地図を動かす（2026-12-22 社長要望: エリア編集中は
      // 左ドラッグが枠づくりになるので、パンしようとして思わぬ所にエリアを作ってしまう。右ならいつでもパン）。
    } else if (tool === "chalk") {
      grab = { kind: "stroke", points: [w] };
    } else if (tool === "eraser") {
      grab = { kind: "rub", touched: new Set(), last: w };
      rubAt(w, grab.touched);
    } else if (tool === "area") {
      const at = areaGrabAt(w);
      if (at && cb.canEditAreas?.()) {
        grab = { kind: "area", ...at, from: w, preview: at.area.box, delta: { x: 0, y: 0 }, problem: null, clamp: null };
        cb.pickArea?.(at.area.id);
      } else if (!at) grab = { kind: "rubber", from: w };
    } else {
      grab = pickGrab(w) ?? grab;
      if (grab.kind === "ant") grab.targets = cb.antTargets?.(grab.owner, grab.from) ?? new Map();
    }
    drag = { id: e.pointerId, start: p, last: p, moved: false, grab };
    canvas.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    const p = local(e);
    screenAim = p;
    pointer = toWorld(p);
    if (drag?.id === e.pointerId) {
      if (distance(p, drag.start) > 4) drag.moved = true;
      const grab = drag.grab;
      if (drag.moved && grab.kind === "pan") {
        cam = bounds({
          x: cam.x - (p.x - drag.last.x) / (z * base),
          y: cam.y - (p.y - drag.last.y) / (z * base),
        });
        goal = { ...cam };
        target = z;
      } else if (drag.moved && grab.kind === "refused" && !grab.told) {
        // つかめないアリをつかもうとした。その場で理由を出す（地図は動かさない）。
        grab.told = true;
        cb.notice?.(grab.reason);
      } else if (grab.kind === "stroke") {
        const last = grab.points[grab.points.length - 1];
        if (distance(last, pointer) > 3 / (base * z)) grab.points.push(pointer);
      } else if (grab.kind === "rub") {
        rubAlong(grab.last, pointer, grab.touched);
        grab.last = pointer;
      } else if (drag.moved && grab.kind === "area") {
        const delta = { x: pointer.x - grab.from.x, y: pointer.y - grab.from.y };
        const others = areasOf()
          .filter((a) => a.id !== grab.area.id)
          .map((a) => a.box);
        let clampReason: "contents" | "min" | null = null;
        if (grab.handle === "move") {
          grab.preview = moveBox(grab.area.box, delta);
          grab.delta = { x: grab.preview.x - grab.area.box.x, y: grab.preview.y - grab.area.box.y };
        } else {
          const sized = resizeBox(grab.area.box, grab.handle, delta, grab.area.contents);
          grab.preview = sized.box;
          clampReason = sized.blocked;
        }
        const problem = areaProblem(grab.preview, others);
        // 止めた理由・置けない理由は、変わった瞬間に知らせる（離してから気づくのでは遅い）。
        const reason = problem ?? (clampReason ? clampMessage[clampReason] : null);
        if (reason && reason !== (grab.problem ?? (grab.clamp ? clampMessage[grab.clamp] : null))) cb.notice?.(reason);
        grab.problem = problem;
        grab.clamp = clampReason;
      }
      canvas.style.cursor = drag.moved
        ? grab.kind === "stroke" || grab.kind === "rubber" || grab.kind === "rub"
          ? "crosshair"
          : grab.kind === "refused"
            ? "not-allowed"
            : "grabbing"
        : canvas.style.cursor;
      drag.last = p;
    } else {
      const tool = read().tool;
      hover = tool ? null : hit(pointer, Date.now());
      hoverArea = tool === "area" ? areaGrabAt(pointer) : null;
      if (tool === "chalk" || tool === "eraser") canvas.style.cursor = "crosshair";
      else if (tool === "area")
        canvas.style.cursor = hoverArea
          ? cb.canEditAreas?.()
            ? hoverArea.handle === "move"
              ? "move"
              : resizeCursor[hoverArea.handle]
            : "not-allowed"
          : "crosshair";
      else {
        const grab = pickGrab(pointer);
        canvas.style.cursor =
          grab?.kind === "ant" || grab?.kind === "sweet"
            ? "grab"
            : grab?.kind === "refused"
              ? "not-allowed"
              : hover || nearNest(pointer)
                ? "pointer"
                : "default";
      }
    }
  };
  const up = (e: PointerEvent) => {
    if (drag?.id !== e.pointerId) return;
    const { grab, moved } = drag;
    const click = !moved && e.button === 0;
    drag = null;
    if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
    canvas.style.cursor = read().tool ? "crosshair" : "default";
    const w = toWorld(local(e));
    if (moved && grab.kind === "ant") {
      // お菓子の上 = 担当にする（別のお菓子から運んだなら付け替え）、お菓子の外 = 外す。元のお菓子に戻したら何もしない。
      const food = hit(w, Date.now());
      if (food === grab.from || (!food && !grab.from)) return;
      cb.dropAnt?.(grab.owner, grab.from, food);
      return;
    }
    if (moved && grab.kind === "refused") return;
    if (moved && grab.kind === "sweet") {
      const to = { x: grab.base.x + w.x - grab.from.x, y: grab.base.y + w.y - grab.from.y };
      if (grab.area && !inside(grab.area.box, to)) {
        cb.notice?.("お菓子は自分のエリアの中で動かしてください（別のエリアへは移せません）");
        return;
      }
      // 大きなお菓子ほど枠の内側へ寄せる（描いたお菓子が枠からはみ出さないように）。
      cb.moveSweet?.(grab.id, grab.area ? clampInto(grab.area.box, to, sweetEdgeGap(grab.size)) : to);
      return;
    }
    if (grab.kind === "rub") {
      // こすった線や字をまとめて消す。返事を待たずに地面から消して見せる（通らなければ restoreErased で戻す）。
      if (grab.touched.size) {
        for (const id of grab.touched) erasing.add(id);
        cb.erasePolicies?.([...grab.touched]);
      } else if (click) cb.notice?.("消したい線や字の上をこすってください");
      return;
    }
    if (grab.kind === "stroke" && strokeLength(grab.points) > 14 / (base * z)) {
      cb.chalkLine?.(simplifyStroke(grab.points, 1.5 / (base * z)), chalkSize());
      return;
    }
    if (moved && grab.kind === "rubber") {
      cb.drawArea?.(boxFromDrag(grab.from, w));
      return;
    }
    if (moved && grab.kind === "area") {
      if (grab.problem) {
        cb.notice?.(grab.problem);
        return;
      }
      const box = grab.preview;
      const same = box.x === grab.area.box.x && box.y === grab.area.box.y && box.w === grab.area.box.w && box.h === grab.area.box.h;
      if (!same) cb.editArea?.(grab.area.id, box, grab.handle === "move" ? grab.delta : null);
      return;
    }
    if (click) {
      const food = hit(w, Date.now());
      if (!food && !read().tool && nearNest(w) && cb.enterNest) {
        cb.enterNest();
        return;
      }
      if (read().tool === "area") {
        // 空いた地面をクリックしたら、選んでいたエリアを外す。
        if (grab.kind === "rubber") cb.pickArea?.(null);
        return;
      }
      cb.pick(w, food);
    }
  };
  const cancel = () => {
    drag = null;
    canvas.style.cursor = "default";
  };
  /** 右ドラッグでパンするので、地図の上ではブラウザの右クリックメニューを出さない。 */
  const contextMenu = (e: MouseEvent) => e.preventDefault();
  const leave = () => {
    pointer = null;
    hover = null;
    screenAim = null;
  };
  const home = () => {
    target = 1;
    goal = { x: 0, y: 0 };
    screenAim = null;
  };
  const key = (e: KeyboardEvent) => {
    const step = 90 / (target * base);
    switch (e.key) {
      case "+":
      case "=":
        setZoom(1.3);
        break;
      case "-":
        setZoom(1 / 1.3);
        break;
      case "Home":
        home();
        break;
      case "ArrowLeft":
        goal = bounds({ ...goal, x: goal.x - step });
        break;
      case "ArrowRight":
        goal = bounds({ ...goal, x: goal.x + step });
        break;
      case "ArrowUp":
        goal = bounds({ ...goal, y: goal.y - step });
        break;
      case "ArrowDown":
        goal = bounds({ ...goal, y: goal.y + step });
        break;
      default:
        return;
    }
    e.preventDefault();
  };
  /**
   * つかんだアリ（とお菓子）を画面の端へ持っていくと、その向きへ地図を送る（2026-12-10 社長要望:
   * 遠くのお菓子は画面の外なので、持ったまま運べるように）。端に近いほど速く、画面の外まで出すといちばん速い。
   */
  function edgeScroll(dt: number) {
    if (!drag?.moved || !screenAim || (drag.grab.kind !== "ant" && drag.grab.kind !== "sweet")) return;
    const push = (v: number, size: number) =>
      v < EDGE_ZONE ? -clamp((EDGE_ZONE - v) / EDGE_ZONE, 0, 1) : v > size - EDGE_ZONE ? clamp((v - (size - EDGE_ZONE)) / EDGE_ZONE, 0, 1) : 0;
    const vx = push(screenAim.x, width),
      vy = push(screenAim.y, height);
    if (!vx && !vy) return;
    // 画面上の速さ（px/秒）を地面の距離へ。端の入り口ではゆっくり、奥ほど速く。
    const speed = (EDGE_SPEED * dt) / 1000 / (base * z);
    const dx = Math.sign(vx) * Math.pow(Math.abs(vx), 1.6) * speed,
      dy = Math.sign(vy) * Math.pow(Math.abs(vy), 1.6) * speed;
    const moved = bounds({ x: cam.x + dx, y: cam.y + dy });
    goal = bounds({ x: goal.x + (moved.x - cam.x), y: goal.y + (moved.y - cam.y) });
    cam = moved;
    // カーソルは止まっていても地面は動いている。持っているものが指に付いてくるよう、地面の位置を取り直す。
    pointer = toWorld(screenAim);
  }
  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  resize();
  canvas.addEventListener("wheel", wheel, { passive: false });
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", cancel);
  canvas.addEventListener("pointerleave", leave);
  canvas.addEventListener("contextmenu", contextMenu);
  canvas.addEventListener("keydown", key);
  function render(time: number) {
    if (!active) return;
    const dt = last ? Math.min(70, time - last) : 16;
    last = time;
    const blend = 1 - Math.exp(-dt / 76);
    const inv = lerp(1 / z, 1 / target, blend);
    z = 1 / inv;
    cam = { x: lerp(cam.x, goal.x, blend), y: lerp(cam.y, goal.y, blend) };
    edgeScroll(dt);
    const level = Math.round(z * 100);
    if (level !== lastZoom) {
      lastZoom = level;
      cb.zoom(level);
    }
    const { world, selected, actor, tool, roles: colonyRoles, emblems, policies, roster } = read(),
      now = Date.now(),
      t = time * 0.001;
    // つかんで動かしている最中のエリア・お菓子は、離す前から中身ごと動いて見せる（置いた感を途切れさせない）。
    const held = drag?.moved ? drag.grab : null;
    // つかんでいるアリと、いま下にあるお菓子（落とせるかの手がかりに使う）。
    const antHeld = heldAnt();
    const antOver = antHeld && pointer ? hit(pointer, now) : null;
    const showNames = base * z >= NAME_ZOOM;
    const memberName = (owner: string) => world.project?.members[owner]?.name ?? "";
    /** アリの足元に名前の札。寄るほど小さく（画面では大きく）なりすぎないよう、文字の大きさを倍率の平方根で割る。 */
    const nameTag = (owner: string, p: Point) => {
      const text = memberName(owner);
      if (!text) return;
      const size = 11 / Math.sqrt(base * z);
      c.save();
      c.font = `bold ${size}px "Yu Gothic UI",sans-serif`;
      // 隣のアリの札と重ならない幅（ROSTER_CELL.w より少し狭く）に収める。
      let shown = text;
      while (shown.length > 1 && c.measureText(shown).width > 54) shown = shown.slice(0, -2) + "…";
      const w = c.measureText(shown).width + size * 0.8;
      const mine = owner === actor;
      c.fillStyle = mine ? "#2f7d6fe8" : "#fff6e2e0";
      c.beginPath();
      c.roundRect(p.x - w / 2, p.y + 4, w, size * 1.35, size * 0.6);
      c.fill();
      c.fillStyle = mine ? "#f2fff9" : "#4a2f1d";
      c.textAlign = "center";
      c.fillText(shown, p.x, p.y + 4 + size * 1.02);
      c.restore();
    };
    const movingArea = held?.kind === "area" && held.handle === "move" ? held : null;
    const carried = movingArea ? new Set(movingArea.area.sweets.map((s) => s.id)) : null;
    const sweetHeld = held?.kind === "sweet" && pointer ? held : null;
    const shiftOf = (foodId: string): Point | null =>
      carried?.has(foodId)
        ? movingArea!.delta
        : sweetHeld?.id === foodId && pointer
          ? { x: pointer.x - sweetHeld.from.x, y: pointer.y - sweetHeld.from.y }
          : null;
    const shifted = (foodId: string, p: Point): Point => {
      const d = shiftOf(foodId);
      return d ? { x: p.x + d.x, y: p.y + d.y } : p;
    };
    const ants: AntAnchor[] = [];
    const spots: { owner: string; p: Point; from: string | null }[] = [];
    const look = (owner: string): Accessory => roleAccessory[colonyRoles?.[owner] ?? "member"];
    const acc = (id: string): Accessory =>
      world.accessories[id] ?? roles.find((r) => r.id === id)?.accessory ?? "scarf";
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const g = c.createLinearGradient(0, 0, width * 0.75, height);
    g.addColorStop(0, "#f6c25e");
    g.addColorStop(0.52, "#efb350");
    g.addColorStop(1, "#e9a64b");
    c.fillStyle = g;
    c.fillRect(0, 0, width, height);
    c.translate(width / 2, height / 2);
    c.scale(base * z, base * z);
    c.translate(-cam.x, -cam.y);
    const marginX = width / (2 * base * z),
      marginY = height / (2 * base * z);
    const inView = (x: number, y: number, pad = 110) =>
      Math.abs(x - cam.x) < marginX + pad && Math.abs(y - cam.y) < marginY + pad;
    if (soil) {
      c.fillStyle = soil;
      c.fillRect(cam.x - marginX, cam.y - marginY, marginX * 2, marginY * 2);
    }
    drawLandscape(c, inView, !world.project);
    if (tool === "area") {
      // エリアを編集するときだけ格子を出す。引いて見ているときは目を粗くする。
      let step = GRID;
      while (step * base * z < 9) step *= 2;
      c.save();
      c.strokeStyle = "#fff4d6";
      c.globalAlpha = 0.32;
      c.lineWidth = 1 / (base * z);
      c.beginPath();
      for (let x = Math.floor((cam.x - marginX) / step) * step; x < cam.x + marginX; x += step) {
        c.moveTo(x, cam.y - marginY);
        c.lineTo(x, cam.y + marginY);
      }
      for (let y = Math.floor((cam.y - marginY) / step) * step; y < cam.y + marginY; y += step) {
        c.moveTo(cam.x - marginX, y);
        c.lineTo(cam.x + marginX, y);
      }
      c.stroke();
      c.restore();
    }
    // エリアの名前は 76% から 200% まで地面に書いておく（2026-12-10 社長要望。以前は 76〜85% でしか出ず、
    // 寄るとすぐ消えた）。76% より引くと区画の札（annotations.ts）が名前を出す。200% を超えたら消す。
    // 文字の大きさは画面上でいつも同じ。枠の上端が画面の外へ出たら、見えている枠の中の上の方へ寄せる。
    // エリアの編集中は枠の上に札で出すので、ここでは書かない。
    const areaNamesShown = tool !== "area" && z >= 0.76 && level <= 200;
    const areaName = (m: Mark) => {
      const unit = 1 / (base * z);
      const xs = m.points.map((q) => q.x),
        ys = m.points.map((q) => q.y);
      const left = Math.min(...xs),
        right = Math.max(...xs),
        top = Math.min(...ys),
        bottom = Math.max(...ys);
      const viewLeft = cam.x - marginX,
        viewRight = cam.x + marginX,
        viewTop = cam.y - marginY,
        viewBottom = cam.y + marginY;
      if (right < viewLeft || left > viewRight || bottom < viewTop || top > viewBottom) return;
      c.save();
      c.textAlign = "left";
      c.font = `600 ${14 * unit}px "Yu Gothic UI",sans-serif`;
      const w = c.measureText(m.name).width;
      // いつもの場所は枠の上端の中ほど（以前と同じ）。
      const peak = m.points.reduce((v, p) => (p.y < v.y ? p : v), m.points[0]);
      let x = peak.x + 15,
        y = peak.y + 22;
      // 画面の外へ出るなら、見えている所へ寄せる。上は一覧のボタンと凡例の下まで。
      x = Math.max(viewLeft + 12 * unit, Math.min(x, viewRight - w - 12 * unit));
      y = Math.max(y, viewTop + 70 * unit);
      // ただし枠の外へは出さない（隣のエリアの名前と取り違えないように）。
      x = Math.max(left + 10 * unit, Math.min(x, right - w - 10 * unit));
      y = Math.min(y, bottom - 12 * unit);
      c.lineJoin = "round";
      c.lineWidth = 3.5 * unit;
      c.strokeStyle = "#fbe2adcc";
      c.strokeText(m.name, x, y);
      c.fillStyle = "#715d3b";
      c.fillText(m.name, x, y);
      c.restore();
    };
    world.marks.forEach((m, i) => {
      if (movingArea && m.team === movingArea.area.id)
        m = { ...m, points: m.points.map((q) => ({ x: q.x + movingArea.delta.x, y: q.y + movingArea.delta.y })) };
      const macro = clamp((0.76 - z) / 0.2, 0, 1);
      const color = m.team
        ? i % 2
          ? macro > 0.5
            ? "#348d81"
            : "#c6efd0"
          : macro > 0.5
            ? "#ab673a"
            : "#fff0cf"
        : "#95724b";
      chalk(c, m.points, !!m.team, m.color && macro > 0.12 ? m.color : color, isRounded(m), macro, base * z);
      if (m.team) {
        if (areaNamesShown) areaName(m);
        return;
      }
      if (z >= 0.76) {
        const p = m.points.reduce((v, p) => (p.y < v.y ? p : v), m.points[0]);
        c.save();
        c.textAlign = "left";
        c.font = '600 14px "Yu Gothic UI",sans-serif';
        c.fillStyle = "#715d3b";
        c.fillText(m.name, p.x + 15, p.y + 22);
        c.restore();
      }
    });
    // 社長のチョーク。引いて見るとはっきり、寄ると薄くなる。見えるだけで、何にも効かない。
    // 消しゴム: こすっている線や字は薄く、消しゴムの下にあるもの（離せば消える）は赤みを帯びて見せる。
    if (erasing.size) {
      const live = new Set((policies ?? []).map((p) => p.Id));
      for (const id of erasing) if (!live.has(id)) erasing.delete(id);
    }
    const rubbing = drag?.grab.kind === "rub" ? drag.grab.touched : null;
    const underEraser = new Set<string>();
    if (tool === "eraser" && pointer && !rubbing) rubAt(pointer, underEraser);
    for (const policy of policies ?? []) {
      if (erasing.has(policy.Id)) continue;
      const alpha = clamp(1.25 - z * 0.75, 0.18, 0.85) * (rubbing?.has(policy.Id) ? 0.2 : 1);
      const ink = underEraser.has(policy.Id) ? "#ffb39c" : "#fffaf0";
      c.save();
      c.globalAlpha = underEraser.has(policy.Id) ? Math.max(alpha, 0.7) : alpha;
      c.strokeStyle = ink;
      c.fillStyle = ink;
      c.lineCap = "round";
      c.lineJoin = "round";
      if (policy.Kind === "line" && policy.Points.length > 1) {
        c.lineWidth = 7 * policy.Size;
        c.beginPath();
        c.moveTo(policy.Points[0][0], policy.Points[0][1]);
        for (const [x, y] of policy.Points.slice(1)) c.lineTo(x, y);
        c.stroke();
      } else if (policy.Text) {
        const size = 46 * policy.Size;
        c.font = `700 ${size}px "Yu Mincho","Hiragino Mincho ProN",serif`;
        c.textAlign = "center";
        c.fillText(policy.Text, policy.X, policy.Y);
        // チョークのかすれ
        c.globalAlpha = alpha * 0.5;
        c.fillStyle = "#e9b66a";
        const r = seeded(policy.Text.length * 31 + Math.round(policy.X));
        const w = c.measureText(policy.Text).width;
        for (let i = 0; i < 40; i++) c.fillRect(policy.X - w / 2 + r() * w, policy.Y - size * 0.8 + r() * size, 3, 1.5);
      }
      c.restore();
    }
    for (const [x, y, s, v] of fixtures) if (inView(x, y)) tuft(c, x, y, s, v);
    for (const k of stones) if (inView(k.x, k.y)) stone(c, k.x, k.y, k.s);
    c.save();
    c.translate(nest.x, nest.y);
    nestBack(c);
    c.restore();
    for (const e of world.events) {
      const age = (now - e.at) / 1000;
      if (e.type !== "drop" || age < 0 || age > 1.55) continue;
      const a = clamp(age / 0.97, 0, 1),
        ease = a * a * (3 - 2 * a),
        sink = clamp((age - 0.9) / 0.42, 0, 1);
      c.save();
      c.translate(
        lerp(e.x, nest.x, ease),
        lerp(e.y, nest.y - 4, ease) - Math.sin(a * Math.PI) * 16 + sink * 8,
      );
      c.scale(1 - 0.94 * sink, 1 - 0.94 * sink);
      c.rotate(0.24 * ease + 0.42 * sink);
      c.globalAlpha = 1 - sink;
      candy(c, e.kind, e.piece, false);
      c.restore();
      const face = e.x < 0 ? 1 : -1,
        carryX = lerp(e.x - face * 22, nest.x - face * 78, ease),
        carryY = lerp(e.y + 3, nest.y + 14, ease);
      workers[e.actor] = { x: carryX, y: carryY };
      ants.push({ id: e.actor, profile: e.actor, p: { x: carryX, y: carryY - 22 } });
      ant(c, carryX, carryY, face, t * 10, a < 1 ? "carry" : "idle", acc(e.actor), 1.07);
      if (age > 0.76 && age < 1.48) {
        const wave = (age - 0.76) / 0.72;
        c.save();
        c.globalAlpha = 1 - wave;
        for (let j = 0; j < 9; j++) {
          const angle = j * 0.698;
          stone(
            c,
            Math.cos(angle) * (24 + wave * 51),
            nest.y + Math.sin(angle) * (6 + wave * 20) - Math.sin(wave * Math.PI) * 11,
            0.49,
          );
        }
        c.restore();
      }
    }
    c.save();
    c.translate(nest.x, nest.y);
    nestLip(c);
    c.restore();
    for (const patrol of patrols) {
      if (world.project) break;
      if (!inView(patrol.x, patrol.y, patrol.radiusX + 60)) continue;
      const angle = t * patrol.speed + patrol.angle;
      const x = patrol.x + patrol.radiusX * Math.sin(angle),
        y = patrol.y + patrol.radiusY * Math.cos(angle);
      const travel =
        dt *
        0.001 *
        patrol.speed *
        Math.hypot(patrol.radiusX * Math.cos(angle), patrol.radiusY * Math.sin(angle));
      const phase = stepPhase(patrol.id, travel, dt);
      ants.push({ id: patrol.id, profile: patrol.id, p: { x, y: y - 21 } });
      ant(
        c,
        x,
        y,
        Math.cos(angle) > 0 ? 1 : -1,
        phase + patrol.angle,
        "walk",
        patrol.accessory,
        patrol.scale,
      );
    }
    function worker(id: string, target: Point, face: number, action: "carry" | "pull" | "idle") {
      const w = workers[id] ?? { ...target };
      workers[id] = w;
      const gap = distance(w, target),
        step = Math.min(1, (dt * 0.33) / Math.max(0.01, gap)),
        dx = target.x - w.x;
      w.x = lerp(w.x, target.x, step);
      w.y = lerp(w.y, target.y, step);
      const phase = stepPhase(id, gap * step, dt);
      if (!inView(w.x, w.y)) return;
      ants.push({ id, profile: id, p: { x: w.x, y: w.y - 22 } });
      if (id === actor && z > 0.65) {
        c.save();
        c.strokeStyle = "#347e72";
        c.lineWidth = 1.8;
        c.beginPath();
        c.ellipse(w.x, w.y + 2, 17, 4.6, 0, 0, Math.PI * 2);
        c.stroke();
        c.restore();
        if (z > 1.7) {
          c.save();
          c.textAlign = "center";
          c.font = 'bold 9px "Yu Gothic UI",sans-serif';
          c.fillStyle = "#316859";
          c.fillText("あなた", w.x, w.y + 16);
          c.restore();
        }
      }
      ant(
        c,
        w.x,
        w.y,
        gap > 9 ? (dx >= 0 ? 1 : -1) : face,
        gap > 9 || action === "carry" ? phase : t * 3,
        gap > 9 ? "walk" : action,
        acc(id),
        1.07,
      );
    }
    const far = base * z < farScale;
    /** 現場目線まで寄ったときだけ、所属チームの紋章をアリの頭上に並べる。 */
    const badges = (owner: string, p: Point) => {
      if (base * z < 1.25) return;
      const list = emblems?.get(owner);
      if (!list?.length) return;
      const shown = list.slice(0, 3);
      shown.forEach((name, i) => emblem(c, p.x + (i - (shown.length - 1) / 2) * 11, p.y - 50, 5, name));
    };
    const crew = world.project?.crew;
    if (crew) {
      // 巣とお菓子のあいだの道。そのお菓子に通うアリが多いほど太く踏み固められる。
      const traffic = new Map<string, { p: Point; n: number }>();
      const foodById = new Map(world.foods.map((f) => [f.id, f]));
      for (const a of crew) {
        const food = foodById.get(a.food);
        if (!food) continue;
        const entry = traffic.get(a.food) ?? { p: shifted(a.food, { x: food.x, y: food.y }), n: 0 };
        entry.n += 1;
        traffic.set(a.food, entry);
      }
      if (traffic.size) {
        c.save();
        c.lineCap = "round";
        for (const { p, n } of traffic.values()) {
          const mid = {
            x: (p.x + nest.x) / 2 + (p.y - nest.y) * 0.08,
            y: (p.y + nest.y) / 2 - (p.x - nest.x) * 0.08,
          };
          c.beginPath();
          c.moveTo(nest.x, nest.y);
          c.quadraticCurveTo(mid.x, mid.y, p.x, p.y);
          c.strokeStyle = "#a8683a1c";
          c.lineWidth = Math.max(3 + n * 2.5, 2 / (base * z));
          c.stroke();
          c.strokeStyle = "#7a4a2a22";
          c.lineWidth = Math.max(1, 0.8 / (base * z));
          c.setLineDash([4, 9]);
          c.stroke();
          c.setLineDash([]);
        }
        c.restore();
      }
    }
    const occupied = new Set(world.foods.filter((f) => f.since !== null).map((f) => f.owner));
    const visibleMembers = world.project
      ? []
      : roles.map(({ id }) => ({ id, point: stations[id] }));
    for (const r of visibleMembers) {
      if (
        occupied.has(r.id) ||
        world.events.some((e) => e.type === "drop" && e.actor === r.id && now - e.at < 1550)
      )
        continue;
      const paused = world.foods.find((f) => f.owner === r.id),
        where = paused && !world.project ? positionAt(paused, now) : null;
      worker(r.id, where ? { x: where.x - 38, y: where.y + 7 } : r.point, r.id === "yui" ? -1 : 1, "idle");
    }
    const positions = world.foods
      .map((f) => ({ f, p: shifted(f.id, positionAt(f, now)) }))
      .sort((a, b) => a.p.y - b.p.y);
    for (const { f, p } of positions) {
      const active = f.since !== null,
        chosen = selected === f.id,
        over = hover === f.id && !tool;
      const face = p.x < 0 ? 1 : -1,
        size = f.size ?? artSize[f.kind] * (f.piece ? 0.65 : 1),
        light = f.kind === "sugar";
      const pullX = p.x + face * (size * 0.82 + 34);
      if (active && f.owner)
        worker(
          f.owner,
          { x: light ? p.x - face * 22 : pullX, y: p.y + (light ? 4 : 8) },
          light ? face : -face,
          light ? "carry" : "pull",
        );
      if (!inView(p.x, p.y)) continue;
      const split = world.events.find(
        (e) => e.type === "split" && (f.id === e.id.slice(0, -6) + "-a" || f.id === e.id.slice(0, -6) + "-b"),
      );
      const a = split ? clamp((now - split.at) / 550, 0, 1) : 1,
        side = f.id.endsWith("-a") ? -1 : 1;
      c.save();
      c.translate(p.x + side * (-27 * (1 - a) + Math.sin(a * Math.PI) * 9), p.y - Math.sin(a * Math.PI) * 7);
      const target = antHeld && f.id !== antHeld.from ? antHeld.targets.get(f.id) : undefined;
      if (target?.ok || (target && antOver === f.id)) {
        // アリを持っている間、落とせるお菓子を光らせる。上に来たら濃く、落とせないお菓子の上では赤くする。
        const hot = antOver === f.id;
        const pulse = 0.5 + 0.5 * Math.sin(t * 5);
        c.save();
        c.fillStyle = target.ok ? "#3fb59a" : "#c4513a";
        c.globalAlpha = hot ? 0.34 : 0.12 + pulse * 0.1;
        c.beginPath();
        c.ellipse(0, 7, size + 18, size * 0.38 + 12, 0, 0, Math.PI * 2);
        c.fill();
        c.globalAlpha = hot ? 1 : 0.55 + pulse * 0.3;
        c.strokeStyle = target.ok ? "#1f7d68" : "#a8392a";
        c.lineWidth = (hot ? 3 : 2) / Math.max(0.6, base * z);
        c.stroke();
        c.restore();
      }
      if (chosen || over) {
        c.save();
        c.setLineDash([5, 5]);
        c.strokeStyle = chosen ? "#704034" : "#fff2ce";
        c.lineWidth = 2;
        c.beginPath();
        c.ellipse(0, 7, size + 12, size * 0.35 + 7, 0, 0, Math.PI * 2);
        c.stroke();
        c.restore();
      }
      const attached = active && f.owner && distance(workers[f.owner], p) < size + 54;
      if (attached && !light) {
        c.save();
        c.strokeStyle = "#785338";
        c.lineWidth = 2.8;
        c.beginPath();
        c.moveTo(face * size * 0.69, -7);
        c.quadraticCurveTo(face * size, -3, face * (size * 0.82 + 18), -7);
        c.stroke();
        c.restore();
      }
      if (f.help) {
        const helperX = -face * (size * 0.75 + 13);
        ant(c, helperX, 8, face, t * 4, "pull", "cap", 0.95);
        ants.push({ id: "help-" + f.id, profile: "helper", p: { x: p.x + helperX, y: p.y - 12 } });
      }
      if (split && a < 1) {
        ant(
          c,
          side * (size * 0.8 + 12 + Math.sin(a * Math.PI) * 9),
          11,
          -side,
          t * 8,
          "pull",
          side < 0 ? "cap" : "scarf",
          1.02,
        );
      }
      c.save();
      if (attached && light) {
        c.translate(0, -12 - Math.abs(Math.cos(phases[f.owner!] ?? 0)) * 0.55);
      }
      if (active) c.rotate(Math.sin(t * 5) * 0.018);
      if (f.bits) (far ? drawSweetFar : drawSweet)(c, f, t);
      else candy(c, f.kind, f.piece, !(attached && light));
      c.restore();
      const d = deadline(f, now),
        show = chosen || over || z > 1.48,
        bar = show || z > 0.8;
      if (bar) {
        // 期日の札はお菓子の絵の上に出す（大きなお菓子ほど高い。sweetFrame）。アリはこの札の下に紋章が来るように立つ。
        const y = f.kind === "lollipop" ? -113 * (f.piece ? 0.72 : 1) : (frameOfKind(f.kind)?.lift ?? -54);
        if (show || d.risk) pill(c, (d.risk ? "!  " : "") + d.label, 0, y, d.risk);
        c.fillStyle = "#f9e5b7";
        c.beginPath();
        c.roundRect(-21, y + 8, 42, 3, 1.5);
        c.fill();
        c.fillStyle = d.risk ? "#bb5637" : "#4d9774";
        c.fillRect(-21, y + 8, 42 * d.fraction, 3);
      }
      if (show && z < 1.4) {
        c.textAlign = "center";
        c.font = 'bold 11px "Yu Gothic UI",sans-serif';
        c.fillStyle = "#53352d";
        c.fillText(f.name, 0, frameOfKind(f.kind)?.name ?? 29);
      }
      c.restore();
    }
    if (crew) {
      const dots: Point[] = [],
        mine: Point[] = [];
      for (const raw of crew) {
        const offset = shiftOf(raw.food);
        const a = offset ? { ...raw, point: { x: raw.point.x + offset.x, y: raw.point.y + offset.y } } : raw;
        let p = a.point,
          face: number = a.face,
          mode: "walk" | "carry" | "pull" | "idle" = "pull",
          phase = t * 7 + a.offset * 40,
          load = false;
        if (a.mode === "carry") {
          const pose = carryPose(a, { x: nest.x, y: nest.y + 6 }, t + a.offset * 30);
          p = pose.p;
          face = pose.face;
          mode = pose.mode;
          load = pose.load;
          phase = t * 11 + a.offset * 40;
        } else if (a.mode === "wait") {
          // 待っているアリも止めない。体を揺らし、ときどき足踏みして向きを変える。
          const u = (t * 0.22 + a.offset) % 1;
          mode = u < 0.16 ? "walk" : "idle";
          phase = u < 0.16 ? t * 12 : t * 2.4 + a.offset * 9;
          if (u >= 0.08 && u < 0.16) face = -face;
        }
        if (!inView(p.x, p.y, 40)) continue;
        if (far) {
          (a.owner === actor ? mine : dots).push(p);
          continue;
        }
        ants.push({ id: a.id, profile: a.owner, p: { x: p.x, y: p.y - 22 }, doing: crewDoing[a.mode] });
        if (a.owner === actor && z > 0.65) {
          c.save();
          c.strokeStyle = "#347e72";
          c.lineWidth = 1.8;
          c.beginPath();
          c.ellipse(p.x, p.y + 2, 17, 4.6, 0, 0, Math.PI * 2);
          c.stroke();
          c.restore();
        }
        if (antHeld?.owner === a.owner && antHeld.from === a.food) continue;
        ant(c, p.x, p.y, face, phase, mode, look(a.owner), 0.95);
        // 食べている・待っているアリはつまめる（外す・別のお菓子へ移す）。運んでいるアリは仕事が済んでいるのでつまめない。
        if (a.mode !== "carry") {
          spots.push({ owner: a.owner, p, from: a.food });
          if (showNames) nameTag(a.owner, p);
        }
        badges(a.owner, p);
        if (load) {
          // 運び去るかけら
          c.fillStyle = "#96503a";
          c.fillRect(p.x + face * 15 - 4, p.y - 22, 8, 6);
        } else if (a.mode === "eat" && (t * 1.3 + a.offset) % 1 < 0.3) {
          // かじり取った欠片が飛ぶ
          const k = ((t * 1.3 + a.offset) % 1) / 0.3;
          c.fillStyle = "#87452f";
          c.fillRect(p.x + face * (18 + k * 10), p.y - 14 - Math.sin(k * Math.PI) * 8, 2.4, 2.4);
        }
      }
      if (far) {
        // 遠景では1匹ずつ描かず、点をまとめて塗る。行列は流れる点の列に見える。
        const s = 3.2 / (base * z);
        c.fillStyle = "#3d1f30";
        c.beginPath();
        for (const p of dots) c.rect(p.x - s / 2, p.y - s, s, s);
        c.fill();
        c.fillStyle = "#1f8a7d";
        c.beginPath();
        for (const p of mine) c.rect(p.x - s / 2, p.y - s, s, s);
        c.fill();
      }
    }
    // 在籍者全員が巣の入口のまわりに1匹ずつ立つ（2026-12-08 社長要望）。ほかのお菓子で働いている人も、
    // ここからつかんでお菓子へ運べば担当にできる（忙しい人に追加で渡せるように）。
    if (world.project && roster?.length) {
      const nearDots: Point[] = [],
        myDots: Point[] = [];
      roster.forEach((r, i) => {
        const p = r.point;
        if (antHeld?.owner === r.owner && antHeld.from === null) return;
        if (!inView(p.x, p.y, 40)) return;
        if (far) {
          (r.owner === actor ? myDots : nearDots).push(p);
          return;
        }
        if (r.owner === actor && z > 0.65) {
          c.save();
          c.strokeStyle = "#347e72";
          c.lineWidth = 1.8;
          c.beginPath();
          c.ellipse(p.x, p.y + 2, 17, 4.6, 0, 0, Math.PI * 2);
          c.stroke();
          c.restore();
        }
        // 待っているアリも止めない。体を揺らし、ときどき足踏みする。顔は巣の入口へ向ける。
        const u = (t * 0.2 + i * 0.37) % 1;
        ant(c, p.x, p.y, p.x > nest.x ? -1 : 1, u < 0.15 ? t * 12 : t * 2.4 + i, u < 0.15 ? "walk" : "idle", look(r.owner), 0.92);
        spots.push({ owner: r.owner, p, from: null });
        ants.push({ id: "roster-" + r.owner, profile: r.owner, p: { x: p.x, y: p.y - 22 }, doing: r.doing });
        if (showNames) nameTag(r.owner, p);
        badges(r.owner, p);
      });
      if (far) {
        const s = 3.2 / (base * z);
        c.fillStyle = "#3d1f30";
        c.beginPath();
        for (const p of nearDots) c.rect(p.x - s / 2, p.y - s, s, s);
        c.fill();
        c.fillStyle = "#1f8a7d";
        c.beginPath();
        for (const p of myDots) c.rect(p.x - s / 2, p.y - s, s, s);
        c.fill();
      }
    }
    // つかんでいるアリ。誰を持っているか分かるよう、倍率に関わらず名前の札を付ける。
    if (antHeld && pointer) {
      c.save();
      c.globalAlpha = 0.25;
      c.fillStyle = "#000";
      c.beginPath();
      c.ellipse(pointer.x, pointer.y + 12, 15, 4, 0, 0, Math.PI * 2);
      c.fill();
      c.restore();
      ant(c, pointer.x, pointer.y - 6, 1, t * 16, "walk", look(antHeld.owner), 1.1);
    }
    antSpots = spots;
    for (const e of world.events) {
      const a = (now - e.at) / 750;
      if (e.type !== "split" || a < 0 || a >= 1) continue;
      c.save();
      c.globalAlpha = 1 - a;
      for (let j = 0; j < 8; j++) {
        const theta = j * 0.78;
        c.save();
        c.translate(
          e.x + Math.cos(theta) * a * 47,
          e.y - 16 + Math.sin(theta) * a * 19 - Math.sin(a * Math.PI) * 22,
        );
        c.rotate(theta + a * 3);
        c.fillStyle = j % 2 ? "#88462b" : "#f7ce8c";
        c.fillRect(-2, -2, 4, 4);
        c.restore();
      }
      c.restore();
    }
    const px = 1 / (base * z);
    const { draft } = read();
    if (draft && tool && pointer) {
      chalk(c, [...draft, pointer], false, "#603f32", false);
      for (const p of [...draft, pointer]) {
        c.beginPath();
        c.arc(p.x, p.y, 4 / z, 0, Math.PI * 2);
        c.fillStyle = "#fff9e8";
        c.fill();
        c.strokeStyle = "#75513b";
        c.lineWidth = 1.5 / z;
        c.stroke();
      }
    }
    // 消しゴムの当たる範囲。どの倍率でも画面で同じ大きさの輪にする。
    if (tool === "eraser" && pointer) {
      c.save();
      c.beginPath();
      c.arc(pointer.x, pointer.y, eraserReach(), 0, Math.PI * 2);
      c.fillStyle = "rgba(255, 250, 240, 0.25)";
      c.fill();
      c.lineWidth = 1.5 * px;
      c.strokeStyle = "#7a5a48";
      c.stroke();
      c.restore();
    }
    // 引いている途中のチョークの線。書き終えたものと同じ見た目にする。
    const stroke = drag?.grab.kind === "stroke" ? drag.grab.points : null;
    if (stroke && stroke.length > 1) {
      const points = stroke;
      c.save();
      c.globalAlpha = 0.85;
      c.strokeStyle = "#fffaf0";
      c.lineCap = "round";
      c.lineJoin = "round";
      c.lineWidth = 7 * chalkSize();
      c.beginPath();
      points.forEach((q, i) => (i ? c.lineTo(q.x, q.y) : c.moveTo(q.x, q.y)));
      c.stroke();
      c.restore();
    }
    const frameBox = (box: Box, color: string, dash: number[], fill?: string) => {
      c.save();
      if (fill) {
        c.fillStyle = fill;
        c.fillRect(box.x, box.y, box.w, box.h);
      }
      c.strokeStyle = color;
      c.lineWidth = 2.5 * px;
      c.setLineDash(dash.map((d) => d * px));
      c.strokeRect(box.x, box.y, box.w, box.h);
      c.restore();
    };
    const label = (text: string, x: number, y: number, warn: boolean, maxWidth = Infinity, flipLeftOf?: number) => {
      c.save();
      c.font = `bold ${13 * px}px "Yu Gothic UI",sans-serif`;
      // 隣のエリアの札と重ならないよう、枠の幅に収まらない名前は末尾を「…」にする。
      let shown = text;
      while (shown.length > 1 && c.measureText(shown).width + 18 * px > maxWidth) shown = shown.slice(0, -2) + "…";
      text = shown;
      const w = c.measureText(text).width + 18 * px;
      // 指の横に出す札は、画面の右端で切れるなら指の左側へ回す。
      const right = cam.x + width / 2 / (base * z) - 8 * px;
      if (flipLeftOf !== undefined && x + w > right) x = Math.max(flipLeftOf - w, cam.x - width / 2 / (base * z) + 8 * px);
      c.fillStyle = warn ? "#7d2f22ee" : "#2f1c10dd";
      c.beginPath();
      c.roundRect(x, y - 20 * px, w, 26 * px, 8 * px);
      c.fill();
      c.fillStyle = warn ? "#ffe3d6" : "#ffe9bf";
      c.textAlign = "left";
      c.fillText(text, x + 9 * px, y - 2 * px);
      c.restore();
    };
    if (tool === "area") {
      // 枠の角をつかめることが分かるように、編集できるエリアには角の印を出す。
      const editable = !!cb.canEditAreas?.();
      const editing = read().editingArea ?? null;
      for (const area of areasOf()) {
        if (!inView(area.box.x + area.box.w / 2, area.box.y + area.box.h / 2, area.box.w + area.box.h)) continue;
        const chosen = editable && editing === area.id;
        const hot = chosen || hoverArea?.area.id === area.id;
        // 選んでいるエリア（Delete で消す対象）は、塗りを付けて分かるようにする。
        frameBox(area.box, hot ? "#2f7d6f" : "#fff6e0", hot ? [] : [8, 6], chosen ? "#2f7d6f1c" : undefined);
        // 編集しているあいだは、どの倍率でもエリアの名前を出しておく（2026-11-28 社長要望）。
        const moving = held?.kind === "area" && held.area.id === area.id ? held.preview : area.box;
        label(chosen ? `${area.name}（Deleteで消す）` : area.name, moving.x + 16 * px, moving.y - 8 * px, false, moving.w - 24 * px);
        if (!editable) continue;
        const r = (hot ? 7 : 5) * px;
        c.save();
        c.fillStyle = "#fffaf0";
        c.strokeStyle = "#2f7d6f";
        c.lineWidth = 2 * px;
        for (const [hx, hy] of [
          [0, 0],
          [0.5, 0],
          [1, 0],
          [1, 0.5],
          [1, 1],
          [0.5, 1],
          [0, 1],
          [0, 0.5],
        ]) {
          c.beginPath();
          c.rect(area.box.x + area.box.w * hx - r, area.box.y + area.box.h * hy - r, r * 2, r * 2);
          c.fill();
          c.stroke();
        }
        c.restore();
      }
    }
    if (antHeld && pointer) {
      // 離す前に、離すと何が起きるかを一言で出す。落とせないお菓子の上では理由を赤で出す。
      const target = antOver && antOver !== antHeld.from ? antHeld.targets.get(antOver) : undefined;
      const hint = antOver
        ? antOver === antHeld.from
          ? "もとのお菓子"
          : (target?.text ?? "ここには落とせません")
        : antHeld.from
          ? "離すと、このお菓子の担当から外す"
          : "お菓子の上で離すと担当";
      const name = memberName(antHeld.owner);
      label(
        name ? `${name}：${hint}` : hint,
        pointer.x + 18 * px,
        pointer.y - 30 * px,
        !!antOver && antOver !== antHeld.from && !target?.ok,
        Infinity,
        pointer.x - 18 * px,
      );
    }
    if (held?.kind === "rubber" && pointer) {
      const box = boxFromDrag(held.from, pointer);
      const problem = areaProblem(box, areasOf().map((a) => a.box));
      frameBox(box, problem ? "#b8432f" : "#2f7d6f", [10, 6], problem ? "#b8432f22" : "#2f7d6f1c");
      label(problem ?? `新しいエリア ${box.w / GRID} × ${box.h / GRID} マス`, box.x, box.y - 8 * px, !!problem);
    }
    if (held?.kind === "area") {
      const reason = held.problem ?? (held.clamp ? clampMessage[held.clamp] : null);
      if (held.clamp === "contents" && held.area.contents)
        frameBox(held.area.contents, "#b8432f", [5, 4], "#b8432f18");
      frameBox(held.preview, held.problem ? "#b8432f" : "#2f7d6f", [], held.problem ? "#b8432f1c" : undefined);
      if (reason) label(reason, held.preview.x, held.preview.y - 8 * px, true);
    }
    const project = (p: Point) => ({
      x: width / 2 + (p.x - cam.x) * base * z,
      y: height / 2 + (p.y - cam.y) * base * z,
    });
    annotations.render({
      world,
      now,
      // エリアを編集するあいだは区画の札を出さない（名前は枠の上に出す）。チョークのあいだは吹き出しを出さない。
      zoom: tool === "area" ? 1 : tool && z > 1 ? 1 : z,
      width,
      height,
      project,
      ants,
      foods: read().hideFoodNotes ? [] : positions,
      selected,
      aim: screenAim ?? { x: width / 2, y: height / 2 },
    });
    for (const track of trackers) track(project, z);
    frame = requestAnimationFrame(render);
  }
  frame = requestAnimationFrame(render);
  if (import.meta.env.DEV) {
    // 開発時だけ、重さの確認用にコンソールから1フレームの描画時間を測れるようにする。
    (window as unknown as { __colonyMeasure?: (zoom: number, frames?: number) => number[] }).__colonyMeasure = (
      level,
      frames = 30,
    ) => {
      target = level;
      const costs: number[] = [];
      for (let i = 0; i < frames; i++) {
        cancelAnimationFrame(frame);
        const started = performance.now();
        render(started + i * 16);
        costs.push(performance.now() - started);
      }
      return costs;
    };
  }
  return {
    zoom: setZoom,
    home,
    setActive(on: boolean) {
      if (on === active) return;
      active = on;
      last = 0;
      cancelAnimationFrame(frame);
      if (on) frame = requestAnimationFrame(render);
    },
    /** 画面上の点（キャンバス左上基準）をワールド座標へ。 */
    worldAt(screen: Point) {
      return toWorld(screen);
    },
    screenAt(p: Point) {
      return { x: width / 2 + (p.x - cam.x) * base * z, y: height / 2 + (p.y - cam.y) * base * z };
    },
    /** 地面の点に DOM を合わせる。毎フレーム呼ぶ。戻り値で外す。 */
    track(fn: (project: (p: Point) => Point, zoom: number) => void) {
      trackers.add(fn);
      return () => {
        trackers.delete(fn);
      };
    },
    /** その点を囲んでいるエリアの枠。 */
    frameAt(p: Point) {
      return areasOf().find((area) => inside(area.box, p)) ?? null;
    },
    /** その点を囲んでいるエリア（一番上のタスク）の ID。 */
    areaAt(p: Point) {
      const frame = areasOf().find((area) => inside(area.box, p));
      if (frame) return frame.id;
      for (const mark of read().world.marks) {
        if (!mark.team || mark.points.length < 3) continue;
        const xs = mark.points.map((q) => q.x),
          ys = mark.points.map((q) => q.y);
        if (p.x >= Math.min(...xs) && p.x <= Math.max(...xs) && p.y >= Math.min(...ys) && p.y <= Math.max(...ys))
          return mark.team;
      }
      return null;
    },
    policyAt(p: Point) {
      for (const policy of read().policies ?? []) {
        if (policy.Kind === "line") {
          const line = policy.Points.map(([x, y]) => ({ x, y }));
          if (distanceToPolyline(p, line) < 3.5 * policy.Size + 8 / (base * z)) return policy.Id;
          continue;
        }
        const size = 46 * policy.Size;
        c.font = `700 ${size}px serif`;
        const w = c.measureText(policy.Text).width;
        if (Math.abs(p.x - policy.X) < w / 2 && p.y < policy.Y + size * 0.2 && p.y > policy.Y - size) return policy.Id;
      }
      return null;
    },
    /** 消しゴムで消せなかった（サーバーに断られた）線や字を、地面に戻す。 */
    restoreErased(ids: string[]) {
      for (const id of ids) erasing.delete(id);
    },
    /** 巣から出てきたとき。入口に寄った状態から引いていく。 */
    leaveNest() {
      cam = { x: nest.x, y: nest.y };
      z = 3;
      target = 1;
      goal = bounds({ x: nest.x, y: nest.y });
    },
    viewpoint(level: number) {
      screenAim = null;
      target = level === 0.27 ? overview() : level;
      if (level <= 1) {
        goal = { x: 0, y: 0 };
        return;
      }
      const { world, actor, selected } = read();
      const food =
        world.foods.find((f) => f.id === selected) ??
        world.foods.find((f) => f.owner === actor) ??
        world.foods.find((f) => f.kind === "sugar") ??
        world.foods[0];
      goal = bounds(food ? positionAt(food, Date.now()) : (workers[actor] ?? nest));
    },
    frameDelivery(p: Point) {
      const visible = (q: Point) =>
        Math.abs(q.x - cam.x) < width / (2 * base * z) - 60 &&
        Math.abs(q.y - cam.y) < height / (2 * base * z) - 55;
      if (visible(p) && visible(nest)) return;
      target = clamp(
        Math.min(
          z,
          width / (base * (Math.abs(p.x - nest.x) + 210)),
          height / (base * (Math.abs(p.y - nest.y) + 175)),
        ),
        Math.min(zoomLimit.min, overview()),
        zoomLimit.max,
      );
      goal = bounds({ x: (p.x + nest.x) / 2, y: (p.y + nest.y) / 2 });
    },
    focus(p: Point) {
      target = Math.max(target, 1.45);
      goal = bounds({ ...p });
    },
    /** 選んだものを見せる。引いて見ていれば寄り、寄っていれば画面の端にあるときだけ動かす。 */
    reveal(p: Point) {
      screenAim = null;
      if (target < 1.3) {
        target = 1.45;
        goal = bounds({ ...p });
        return;
      }
      const s = { x: width / 2 + (p.x - cam.x) * base * z, y: height / 2 + (p.y - cam.y) * base * z };
      if (s.x < 120 || s.x > width - 120 || s.y < 100 || s.y > height - 160) goal = bounds({ ...p });
    },
    destroy() {
      cancelAnimationFrame(frame);
      annotations.clear();
      ro.disconnect();
      canvas.removeEventListener("wheel", wheel);
      canvas.removeEventListener("pointerdown", down);
      canvas.removeEventListener("pointermove", move);
      canvas.removeEventListener("pointerup", up);
      canvas.removeEventListener("pointercancel", cancel);
      canvas.removeEventListener("pointerleave", leave);
      canvas.removeEventListener("contextmenu", contextMenu);
      canvas.removeEventListener("keydown", key);
    },
  };
}
