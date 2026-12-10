import type { ActiveTimer, ColonyPlacement, MemberView, Task, User } from "../types";
import type { AreaFrame, AreaSweet, Box as GroundBox, ColonyMember, CrewAnt, Food, Mark, Point, World } from "./model";
// groundEdit.ts の EDGE_GAP / clampInto と同じ。node のテストで実行時 import を避けるため複製している。
const EDGE_GAP = 46;
function clampInto(box: GroundBox, p: Point, gap = EDGE_GAP): Point {
  const gx = Math.min(gap, box.w / 2),
    gy = Math.min(gap, box.h / 2);
  return {
    x: Math.max(box.x + gx, Math.min(box.x + box.w - gx, p.x)),
    y: Math.max(box.y + gy, Math.min(box.y + box.h - gy, p.y)),
  };
}
// model.ts の nest と同じ位置。node のテストで実行時 import を避けるため複製している。
const nest = { x: 0, y: 18 };

const areaColors = ["#a65d38", "#317e72", "#91629d", "#527990", "#8c7836", "#ad6570"];
/** お菓子1つの置き場の大きさ。板チョコが最大で幅160ほどになる。 */
const slot = { w: 250, h: 205 };
/** 1つのお菓子のまわりに描くアリの上限。多すぎると何をしているか読めなくなる。 */
const crewCap = { eat: 3, wait: 2, carry: 2 };

function progress(task: Task) {
  return Math.max(0, Math.min(100, Number(task.ProgressRate) || 0));
}

function clean(name: string) {
  return (name ?? "").replace(/_x000D_|\r?\n/gi, " ");
}

// ---- 予定の進み具合（巣の外の円グラフ） ----

/** 予定を数える暦。today と休日は YYYY-MM-DD。土日はいつも休み。 */
export interface Schedule {
  today: string;
  holidays: string[];
}

/** 実際の進み具合と、今日の終わりまでに進んでいるはずの進み具合（どちらも 0〜100）。 */
export interface Pace {
  actual: number;
  planned: number;
}

const DAY = 86400000;
function dayNumber(iso: string) {
  const [y, m, d] = String(iso ?? "").slice(0, 10).split("-").map(Number);
  const value = Date.UTC(y, (m || 1) - 1, d || 1);
  return Number.isFinite(value) ? Math.floor(value / DAY) : NaN;
}
/** 1970-01-01 は木曜。日=0 … 土=6。 */
const dayOfWeek = (n: number) => (((n + 4) % 7) + 7) % 7;
const isWeekday = (n: number) => dayOfWeek(n) !== 0 && dayOfWeek(n) !== 6;

/** 稼働日の暦。休日は平日に当たるものだけを持ち、二重に引かない。 */
function workCalendar(holidays: string[]) {
  const off = [...new Set(holidays.map(dayNumber))].filter((n) => Number.isFinite(n) && isWeekday(n)).sort((a, b) => a - b);
  const firstAtOrAfter = (n: number) => {
    let lo = 0,
      hi = off.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (off[mid] < n) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  /** a〜b（両端を含む）の稼働日の数。 */
  return (a: number, b: number) => {
    if (b < a) return 0;
    const days = b - a + 1;
    const weeks = Math.floor(days / 7);
    let count = weeks * 5;
    for (let i = 0; i < days % 7; i++) if (isWeekday(a + weeks * 7 + i)) count++;
    return count - (firstAtOrAfter(b + 1) - firstAtOrAfter(a));
  };
}

/** 稼働日の数（start〜end、両端を含む）。テストと説明のために公開する。 */
export function workdaysBetween(start: string, end: string, holidays: string[] = []) {
  return workCalendar(holidays)(dayNumber(start), dayNumber(end));
}

/**
 * タスクごとの「今日の終わりまでに進んでいるはずの進み具合」（0〜100）。
 *
 * 末端は着手日〜期日の稼働日のうち、今日までに過ぎた割合。今日は終わったものとして数える
 * （今日が期日の仕事は 100%、今日から始める5日の仕事は 20%）。
 * 親は実際の進み具合（サーバーの進捗率）と同じまとめ方: 中止でない子の見積で重み付けする。
 * 同じ物差しで比べないと、予定と実際の差が見積の配分の違いで出てしまう。
 */
export function plannedProgressMap(tasks: Task[], schedule: Schedule) {
  const today = dayNumber(schedule.today);
  const workdays = workCalendar(schedule.holidays);
  const children = new Map<string, Task[]>();
  for (const task of tasks)
    if (task.ParentTaskId) children.set(task.ParentTaskId, [...(children.get(task.ParentTaskId) ?? []), task]);
  const leafPlanned = (task: Task) => {
    const start = dayNumber(task.StartDate);
    const end = Math.max(start, dayNumber(task.EndDate));
    if (!Number.isFinite(start) || !Number.isFinite(end) || !Number.isFinite(today)) return 0;
    if (today < start) return 0;
    if (today >= end) return 100;
    const total = workdays(start, end);
    // 土日だけの仕事など稼働日が無いときは、暦の日数で割る。
    if (total <= 0) return (100 * (today - start + 1)) / (end - start + 1);
    return (100 * workdays(start, today)) / total;
  };
  type Agg = { assigned: number; planned: number; aborted: boolean };
  const memo = new Map<string, Agg>();
  const walk = (task: Task, guard = 0): Agg => {
    const known = memo.get(task.Id);
    if (known) return known;
    const kids = guard > 64 ? [] : children.get(task.Id) ?? [];
    let result: Agg;
    if (!kids.length) {
      const aborted = task.Status === "Abort";
      result = { assigned: aborted ? 0 : Math.max(0, task.AssignedManHour || 0), planned: leafPlanned(task), aborted };
    } else {
      const aggs = kids.map((kid) => walk(kid, guard + 1));
      const weighted = aggs.filter((a) => !a.aborted && a.assigned > 0);
      const aborted = aggs.every((a) => a.aborted);
      if (weighted.length) {
        const assigned = weighted.reduce((s, a) => s + a.assigned, 0);
        result = { assigned, planned: weighted.reduce((s, a) => s + a.assigned * a.planned, 0) / assigned, aborted };
      } else if (aborted) result = { assigned: 0, planned: 0, aborted };
      else result = { assigned: Math.max(0, task.AssignedManHour || 0), planned: leafPlanned(task), aborted };
    }
    memo.set(task.Id, result);
    return result;
  };
  const planned = new Map<string, number>();
  for (const task of tasks) planned.set(task.Id, Math.max(0, Math.min(100, walk(task).planned)));
  return planned;
}

/** 円グラフの扇の大きさ（0〜100）。予定どおり進んだ分・予定より先に進んだ分・足りない分・まだ先の分。 */
export function paceParts({ actual, planned }: Pace) {
  const a = Math.max(0, Math.min(100, actual)),
    p = Math.max(0, Math.min(100, planned));
  return { done: Math.min(a, p), ahead: Math.max(0, a - p), behind: Math.max(0, p - a), rest: 100 - Math.max(a, p) };
}

/** 予定との差を一言で。1% 未満は「予定どおり」とする（端数で先行・遅れと言わない）。 */
export function paceText(pace: Pace) {
  const gap = paceGap(pace);
  return gap === "予定どおり" ? gap : "予定より " + gap;
}

/** 予定との差だけ（「7% 不足」「32% 先」）。狭い札に使う。 */
export function paceGap(pace: Pace) {
  const diff = Math.round(pace.actual) - Math.round(pace.planned);
  if (diff === 0) return "予定どおり";
  return diff > 0 ? `${diff}% 先` : `${-diff}% 不足`;
}

/**
 * お菓子の当たり判定と吹き出しの基準になる半径。描画（sweetArt.ts）の大きさに合わせる。
 * 種類ごとにいつも同じ。割っても欠けても外形は変えない（2026-11-28: 割る前のお菓子が小さすぎた）。
 */
export function sweetSize(plan: Pick<SweetPlan, "kind">) {
  return sizeByKind[plan.kind] ?? 30;
}
const sizeByKind: Record<SweetKind, number> = {
  crumb: 22,
  sugar: 30,
  bonbon: 52,
  chocolate: 84,
  // 板チョコより大きい4つ。エリアの最小の広さ（300×260）に収まる大きさまで。
  rollcake: 90,
  wholecake: 100,
  watermelon: 110,
  candyhouse: 120,
};

/**
 * お菓子の中心をエリアの縁から離す幅。描いたお菓子が枠からはみ出さない広さで、ここより内側へは
 * エリアを縮められない（contents）。置く・動かすときも同じ幅で枠の内側へ寄せる。
 */
export function sweetEdgeGap(size: number) {
  return Math.max(EDGE_GAP, size + 8);
}

/** 板チョコ1枚の大きさ（傾ける前）。割っても欠けても外形は変えない。 */
export const BAR = { w: 152, h: 102 };

/**
 * 板チョコの升をかけら（末端）へ割り当てる。升は縦に並べてから次の列へ数え、
 * 前のかけらから順に同じくらいの数ずつ受け持つ。かけらが 12 を超えたら升を細かくする（外形は同じ）。
 */
export function chocolateSquares(groups: BitState[][]) {
  const found = groups.flatMap((group, g) => group.map((state) => ({ group: g, state })));
  const cells = found.length ? found : [{ group: 0, state: "open" as BitState }];
  const n = cells.length;
  let cols = 4,
    rows = 3;
  while (cols * rows < n) {
    if (cols / rows <= 4 / 3) cols++;
    else rows++;
  }
  const total = cols * rows;
  const owner: number[] = [];
  for (let i = 0; i < n; i++) {
    const count = Math.floor(total / n) + (i < total % n ? 1 : 0);
    for (let k = 0; k < count; k++) owner.push(i);
  }
  return { cells, cols, rows, owner };
}

function toFood(plan: SweetPlan, point: Point, byId: Map<string, Task>, planned?: Map<string, number>): Food {
  const root = plan.root;
  const plannedRate = planned?.get(root.Id);
  const leaves = plan.leafIds.map((id) => byId.get(id)!).filter(Boolean);
  const estimate = leaves.reduce((s, t) => s + (t.AssignedManHour || 0), 0) / 60;
  const booked = leaves.reduce((s, t) => s + (t.ActualManHour || 0), 0) / 60;
  const date = Date.parse(root.EndDate + "T23:59:59");
  return {
    id: root.Id,
    name: clean(root.Name),
    ...point,
    kind: plan.kind,
    weight: [1, 2, 3, 5, 6, 8, 10, 12][kindBySize.indexOf(plan.kind)] ?? 1,
    due: Number.isFinite(date) ? date : Infinity,
    // お菓子そのものは引っ張らない。アリの動きは crew で描く。
    since: null,
    owner: null,
    progress: 0,
    help: false,
    sales: 0,
    profit: 0,
    piece: 0,
    requirement: "",
    bits: plan.bits,
    size: sweetSize(plan),
    pace: plannedRate === undefined ? undefined : { actual: progress(root), planned: plannedRate },
    task: {
      progress: progress(root),
      signal: root.Signal,
      status: root.Status,
      planned: "",
      outputs: "",
    },
    detail: {
      input: "",
      output: "",
      issue: root.Memo?.replace(/_x000D_/gi, "\n") || "未登録",
      estimateMH: estimate,
      bookedMH: booked,
      baseProgress: 0,
      origin: point,
    },
  };
}

function hash(text: string) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
const overlaps = (a: Box, b: Box, gap: number) =>
  a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * 区画を巣のまわりへ渦巻き状に詰める。WBS 順に巣の近くから埋まるので、
 * 会社規模でも縦や横に伸びきらず、全体表示で一望できる。
 */
export function packAroundNest(sizes: { w: number; h: number }[], fixed: Box[] = []): Box[] {
  // 利用者が置いたエリア（fixed）はよけて詰める。
  const placed: Box[] = [{ x: nest.x - 230, y: nest.y - 150, w: 460, h: 300 }, ...fixed];
  const out: Box[] = [];
  for (const size of sizes) {
    let found: Box | null = null;
    const step = Math.max(60, Math.sqrt(size.w * size.h) / 5);
    for (let r = 0; !found && r < 200_000; r += step) {
      const count = Math.max(8, Math.ceil((2 * Math.PI * r) / step));
      for (let k = 0; k < count && !found; k++) {
        const a = (k / count) * Math.PI * 2 - Math.PI / 2;
        const box = {
          x: nest.x + Math.cos(a) * r * 1.35 - size.w / 2,
          y: nest.y + Math.sin(a) * r - size.h / 2,
          w: size.w,
          h: size.h,
        };
        if (!placed.some((p) => overlaps(box, p, 60))) found = box;
      }
    }
    const box = found ?? { x: 0, y: 0, ...size };
    placed.push(box);
    out.push(box);
  }
  return out;
}

/** 運び手の往復。巣とお菓子の距離に応じて速さを変え、遠くても往復が長くなりすぎないようにする。 */
export function carryPose(ant: CrewAnt, home: Point, seconds: number) {
  const length = Math.max(1, Math.hypot(ant.point.x - home.x, ant.point.y - home.y));
  const speed = Math.max(55, length / 16);
  const walk = length / speed,
    pause = 0.9,
    total = walk * 2 + pause * 2;
  const t = ((((seconds / total + ant.offset) % 1) + 1) % 1) * total;
  const at = (k: number) => ({ x: home.x + (ant.point.x - home.x) * k, y: home.y + (ant.point.y - home.y) * k });
  const outward = ant.point.x >= home.x ? 1 : -1;
  // 巣 → お菓子（手ぶら）→ かじり取る → 巣へ（かけらを運ぶ）→ 下ろす
  if (t < walk) return { p: at(t / walk), face: outward, mode: "walk" as const, load: false };
  if (t < walk + pause) return { p: ant.point, face: ant.face, mode: "pull" as const, load: false };
  if (t < walk * 2 + pause)
    return { p: at(1 - (t - walk - pause) / walk), face: -outward, mode: "carry" as const, load: true };
  return { p: home, face: 1, mode: "idle" as const, load: false };
}

export function colonyCanEdit(task: Task, user: User | undefined) {
  return !!user?.IsActive && (task.AssigneeUserId === user.Id || user.IsTopManager);
}

export type Placements = Record<string, ColonyPlacement>;

/** 置き場所の保存されたエリアの枠。お菓子の置き場所（点）は null。 */
export function frameOf(placements: Placements, id: string): Box | null {
  const p = placements[id];
  return p && p.W != null && p.H != null ? { x: p.X, y: p.Y, w: p.W, h: p.H } : null;
}

/**
 * 枠の中で、まだ置き場所の決まっていないお菓子を空いた升へ順に並べる。
 * 置き場所の保存されたお菓子がいる升は飛ばす。升が足りなければ枠を下へ伸ばす（表示だけ）。
 */
function fillSlots(box: Box, columns: number, taken: Point[], count: number, seeds: string[]) {
  const points: Point[] = [];
  const near = (center: Point) =>
    taken.some((p) => Math.abs(p.x - center.x) < slot.w * 0.55 && Math.abs(p.y - center.y) < slot.h * 0.55);
  for (let cell = 0; points.length < count && cell < 100_000; cell++) {
    const col = cell % columns,
      row = Math.floor(cell / columns);
    const id = seeds[points.length];
    const center = {
      x: box.x + 30 + col * slot.w + slot.w / 2,
      y: box.y + 70 + row * slot.h + slot.h * 0.6,
    };
    if (near(center)) continue;
    // 置き場の中で少しずらし、格子に並んだ印象を和らげる。
    points.push({ x: center.x + (hash(id) - 0.5) * 36, y: center.y + (hash(id + "y") - 0.5) * 24 });
  }
  // 最後のお菓子の中心が縁に掛からない高さ。利用者が決めた枠は、本当に足りないときだけ伸ばす。
  const bottom = points.length ? Math.max(...points.map((p) => p.y)) + 24 : box.y;
  return { points, bottom };
}

export function buildProjectColony(
  tasks: Task[],
  users: User[],
  members: MemberView[],
  actor: string,
  activeTimer: ActiveTimer | null,
  showClosed: boolean,
  placements: Placements = {},
  schedule?: Schedule,
) {
  const byId = new Map(tasks.map((task) => [task.Id, task]));
  // 予定の進み具合。暦が無いとき（古いサーバー）は出さず、今までどおり実際の進み具合だけを描く。
  const planned = schedule ? plannedProgressMap(tasks, schedule) : undefined;
  const framed = new Set(Object.keys(placements).filter((id) => frameOf(placements, id)));
  const { districts, parentIds } = planSweets(tasks, activeTimer, framed);
  // 利用者が置いたエリアは、お菓子が無くても（食べ尽くしても）枠を残す。場所として使い続けるので。
  const shown = districts
    .map((d) => ({ ...d, all: d.sweets, sweets: d.sweets.filter((s) => showClosed || !s.finished) }))
    .filter((d) => d.sweets.length || framed.has(d.root.Id));
  const sizes = shown.map((d) => {
    const columns = Math.max(1, Math.ceil(Math.sqrt(d.sweets.length * 1.3)));
    const rows = Math.ceil(d.sweets.length / columns);
    return { w: columns * slot.w + 60, h: rows * slot.h + 70, columns };
  });
  const fixed = shown.flatMap((d) => frameOf(placements, d.root.Id) ?? []);
  const loose = packAroundNest(
    sizes.filter((_, i) => !framed.has(shown[i].root.Id)),
    fixed,
  );
  let looseIndex = 0;
  const boxes = shown.map((d) => frameOf(placements, d.root.Id) ?? loose[looseIndex++]);
  const areas: AreaFrame[] = [];
  const marks: Mark[] = [];
  const foods: Food[] = [];
  const crew: CrewAnt[] = [];
  const positions = new Map<string, Point>();
  /** タスクID → それを含むお菓子（ルートのタスクID）。 */
  const foodOf = new Map<string, string>();
  const firstSeen = new Map<string, Point>();
  // 区画ごと食べ尽くして描かないタスクは、運び込まれた先の巣を指す（描く区画は下で上書きする）。
  for (const d of districts)
    for (const plan of d.sweets)
      for (const id of [d.root.Id, plan.root.Id, ...plan.leafIds]) positions.set(id, { x: nest.x, y: nest.y });
  let extentX = 625,
    extentY = 370;
  shown.forEach((district, index) => {
    const placedBox = framed.has(district.root.Id);
    let box = boxes[index];
    const columns = placedBox ? Math.max(1, Math.floor((box.w - 60) / slot.w)) : sizes[index].columns;
    // 置き場所の保存されたお菓子はその点に（枠の外へ出ていたら内側へ寄せて）、残りは空いた升へ。
    const spotOf = new Map<string, Point>();
    for (const plan of district.sweets) {
      const p = placements[plan.root.Id];
      if (p && p.W == null) spotOf.set(plan.root.Id, clampInto(box, { x: p.X, y: p.Y }));
    }
    const unplaced = district.sweets.filter((plan) => !spotOf.has(plan.root.Id));
    const filled = fillSlots(box, columns, [...spotOf.values()], unplaced.length, unplaced.map((plan) => plan.root.Id));
    if (filled.bottom > box.y + box.h) box = { ...box, h: filled.bottom - box.y };
    unplaced.forEach((plan, i) => spotOf.set(plan.root.Id, filled.points[i]));
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };
    extentX = Math.max(extentX, Math.abs(box.x), Math.abs(box.x + box.w));
    extentY = Math.max(extentY, Math.abs(box.y), Math.abs(box.y + box.h));
    // 食べ尽くして描かないお菓子のタスクも、一覧から選んだら区画へ寄れるようにする。
    for (const plan of district.all) for (const id of [plan.root.Id, ...plan.leafIds]) positions.set(id, center);
    positions.set(district.root.Id, center);
    let leaves = 0,
      active = 0,
      done = 0;
    const areaSweets: AreaSweet[] = [];
    let contents: Box | null = null;
    // 表示していない（食べ終えた）お菓子も、置き場所があればエリアと一緒に動かす。
    for (const plan of district.all) {
      const p = placements[plan.root.Id];
      if (plan.finished && !showClosed && p && p.W == null)
        areaSweets.push({ id: plan.root.Id, x: p.X, y: p.Y, done: true, placed: true });
    }
    district.sweets.forEach((plan) => {
      const jitter = hash(plan.root.Id);
      const point = spotOf.get(plan.root.Id)!;
      const food = toFood(plan, point, byId, planned);
      areaSweets.push({ id: plan.root.Id, ...point, done: plan.finished, placed: !!placements[plan.root.Id] });
      if (!plan.finished) {
        // 描いたお菓子が枠からはみ出さない広さ。ここより内側へはエリアを縮められない。
        const r = sweetEdgeGap(food.size ?? 30);
        const own = { x: point.x - r, y: point.y - r, w: r * 2, h: r * 2 };
        contents = contents
          ? {
              x: Math.min(contents.x, own.x),
              y: Math.min(contents.y, own.y),
              w: Math.max(contents.x + contents.w, own.x + own.w) - Math.min(contents.x, own.x),
              h: Math.max(contents.y + contents.h, own.y + own.h) - Math.min(contents.y, own.y),
            }
          : own;
      }
      foods.push(food);
      for (const id of [plan.root.Id, ...plan.leafIds]) foodOf.set(id, plan.root.Id);
      for (const id of [plan.root.Id, ...plan.leafIds]) positions.set(id, point);
      leaves += plan.bits.leaves;
      active += plan.bits.active;
      done += plan.bits.done;
      // アリはお菓子の横と手前に立つ（期日の札とチームの紋章が重ならないように。standSpots）。
      // 左右どちらから埋めるかはお菓子ごとに変え、どれも同じ並びに見えないようにする。
      const stand = standSpots(plan.kind);
      const flip = jitter < 0.5 ? 1 : -1;
      const ring = (who: string[], mode: CrewAnt["mode"], cap: number, spots: Point[]) =>
        who.slice(0, Math.min(cap, spots.length)).forEach((owner, k) => {
          const at = { x: point.x + spots[k].x * flip, y: point.y + spots[k].y };
          crew.push({
            id: mode + ":" + plan.root.Id + ":" + owner,
            owner,
            food: plan.root.Id,
            mode,
            point: at,
            face: at.x < point.x ? 1 : -1,
            offset: hash(owner + plan.root.Id),
          });
          if (!firstSeen.has(owner)) firstSeen.set(owner, at);
        });
      ring(plan.eaters, "eat", crewCap.eat, stand.eat);
      ring(plan.waiters, "wait", crewCap.wait, stand.wait);
      if (!plan.finished) ring(plan.carriers, "carry", crewCap.carry, stand.carry);
    });
    const root = district.root;
    marks.push({
      id: root.Id,
      team: root.Id,
      name: clean(root.Name),
      color: areaColors[index % areaColors.length],
      rounded: true,
      points: [
        { x: box.x, y: box.y },
        { x: center.x, y: box.y - 16 },
        { x: box.x + box.w, y: box.y },
        { x: box.x + box.w + 16, y: center.y },
        { x: box.x + box.w, y: box.y + box.h },
        { x: center.x, y: box.y + box.h + 16 },
        { x: box.x, y: box.y + box.h },
        { x: box.x - 16, y: center.y },
      ],
      summary: {
        percent: Math.round(progress(root)),
        planned: planned?.get(root.Id),
        count: leaves,
        active,
        completed: done,
      },
    });
    areas.push({ id: root.Id, name: clean(root.Name), box, sweets: areaSweets, contents, placed: placedBox });
  });
  // 区画とお菓子の間にある中間の親は、子孫のお菓子の位置へ寄せる。
  const childIds = new Map<string, string[]>();
  for (const task of tasks)
    if (task.ParentTaskId) childIds.set(task.ParentTaskId, [...(childIds.get(task.ParentTaskId) ?? []), task.Id]);
  const locate = (id: string, guard = 0): Point | undefined => {
    const known = positions.get(id);
    if (known || guard > 64) return known;
    for (const child of childIds.get(id) ?? []) {
      const p = locate(child, guard + 1);
      if (p) {
        positions.set(id, p);
        return p;
      }
    }
    return undefined;
  };
  for (const task of tasks) if (!task.IQuavisSyncExcluded) locate(task.Id);
  const profiles = new Map(members.map((member) => [member.UserId, member.Profile.FormationRole]));
  const liveMembers: Record<string, ColonyMember> = {};
  for (const user of users) {
    liveMembers[user.Id] = {
      point: firstSeen.get(user.Id) ?? { x: 115, y: 65 },
      name: user.Name,
      role: profiles.get(user.Id) || (user.IsTopManager ? "Top Manager" : ""),
    };
  }
  const delivered = districts.reduce((s, d) => s + d.sweets.reduce((t, p) => t + p.bits.done, 0), 0);
  const world: World = {
    version: 1,
    foods,
    marks,
    teams: [],
    events: [],
    credits: {},
    accessories: {},
    delivered,
    project: { members: liveMembers, extent: { x: extentX + 160, y: extentY + 150 }, crew, areas },
  };
  return { world, positions, parentIds, foodOf, areas, kinds: sweetRules };
}

/** api.splitTask へ渡す子1つ分。 */
export interface SplitChild {
  ExistingTaskId?: string;
  ExpectedRevision?: string;
  Name: string;
  AssignedManHour: number;
  ActualManHour: number;
  EndDate: string;
  Memo: string;
  AssigneeUserId: string;
}

/**
 * お菓子（またはそのかけら）を、もう1つ割る（2026-11-28 社長要望: 割ってから子に名前をつける）。
 * - まだ割っていなければ2つに割る。見積は割る前の見積を等分し、実績は分割の決まり
 *   （子の実績の合計 = 親の実績）に合わせて最初のかけらへ寄せる。
 * - 割ってあれば、既存のかけらはそのまま（再分割は既存の子を全部含める決まり）、新しいかけらを1つ足す。
 *   新しいかけらの見積は、既存のかけらの一番小さい見積にそろえる。
 * 名前は仮。割ったあと吹き出しで書き換えてもらう。
 */
export function planSplit(parent: Task, children: Task[]): SplitChild[] {
  const fresh = (index: number, minutes: number, actual: number): SplitChild => ({
    Name: `かけら${index + 1}`,
    AssignedManHour: minutes,
    ActualManHour: actual,
    EndDate: parent.EndDate,
    Memo: "",
    AssigneeUserId: parent.AssigneeUserId ?? "",
  });
  if (!children.length) {
    const total = Math.max(0, Math.round(parent.AssignedManHour || 0));
    const half = Math.floor(total / 2);
    return [fresh(0, total - half, Math.max(0, Math.round(parent.ActualManHour || 0))), fresh(1, half, 0)];
  }
  const kept = [...children].sort(compareWbs).map((child) => ({
    ExistingTaskId: child.Id,
    ExpectedRevision: child.Revision,
    Name: child.Name,
    AssignedManHour: child.AssignedManHour,
    ActualManHour: child.ActualManHour,
    EndDate: child.EndDate,
    Memo: child.Memo ?? "",
    AssigneeUserId: child.AssigneeUserId ?? "",
  }));
  const sizes = children.map((child) => child.AssignedManHour).filter((m) => m > 0);
  return [...kept, fresh(children.length, sizes.length ? Math.min(...sizes) : 60, 0)];
}

/** そのかけらを、さらに割れるか。depth = お菓子のいちばん上を 0 とした深さ。種類ごとの階層までしか割らない。 */
export function canSplitAt(kind: SweetKind, depth: number) {
  return depth < sweetRules[kind].levels;
}

/** 落としたばかりで、名前を入れる前のお菓子。保存したときと同じ姿で、落とした場所に描く。 */
export function draftFood(id: string, size: number, point: Point, name: string): Food {
  const fake = {
    Id: id,
    Name: name || "（名前を入れてください）",
    ParentTaskId: null,
    Status: "NotStart",
    ProgressRate: 0,
    AssignedManHour: 0,
    ActualManHour: 0,
    EndDate: "",
    CreateDate: "",
    WbsSortOrder: null,
    Signal: "Blue",
    AssigneeUserId: null,
    Memo: "",
    ColonySize: size,
    IQuavisSyncExcluded: false,
  } as unknown as Task;
  const plan = planSweets([fake]).districts[0].sweets[0];
  return { ...toFood(plan, point, new Map([[id, fake]])), draft: true };
}

// タスクツリーを「お菓子」にまとめる純粋関数（2026-11-22 決定のルール）。
// - かけら = 分解しない1つの仕事、角砂糖（規模 小）= 1階層、包みキャンディー（中）= 2階層、板チョコ（大）= 3階層。
//   種類は深さで決まる。巣の外で置いたお菓子は、置いたときの大きさ（ColonySize）より小さくは見せない。
// - 板チョコより大きい4つ（2026-12-10 社長要望）: ロールケーキ（1本）→ ホールケーキ → スイカ（大玉）→ お菓子の家。
//   板チョコより太い1本、まるいケーキまるごと、それより大きな果物、最後は家そのもの、と順に大きくなる。
//   手持ちから置いたときだけ出る（深さからは板チョコまで）。割れる深さは板チョコと同じ 3 階層。
// - 区画（エリア）= 一番上のタスク。エリアそのものはお菓子にせず、その下の仕事をお菓子にする（2026-11-26）。
// - 1階層あたりの分割は最大 10。
// - 見た目は「階層と個数がなんとなく合っている」程度にとどめる。仕事の中身や工数の比はこの画面で表さない。
// - 末端の状態だけを見る。完了・中止 = 運び去られて欠ける、着手 = アリが食べている。

export type SweetKind =
  | "crumb"
  | "sugar"
  | "bonbon"
  | "chocolate"
  | "rollcake"
  | "wholecake"
  | "watermelon"
  | "candyhouse";
export type BitState = "open" | "active" | "done";

export const sweetRules: Record<SweetKind, { label: string; scale: string; levels: number }> = {
  crumb: { label: "かけら", scale: "最小", levels: 0 },
  sugar: { label: "角砂糖", scale: "小", levels: 1 },
  bonbon: { label: "包みキャンディー", scale: "中", levels: 2 },
  chocolate: { label: "板チョコ", scale: "大", levels: 3 },
  rollcake: { label: "ロールケーキ", scale: "特大", levels: 3 },
  wholecake: { label: "ホールケーキ", scale: "1週間", levels: 3 },
  watermelon: { label: "スイカ", scale: "2週間", levels: 3 },
  candyhouse: { label: "お菓子の家", scale: "1か月", levels: 3 },
};
export const maxSplit = 10;
/** 1つの房（チョコなら列、キャンディーなら扇）に描くかけらの上限。超えた分はまとめて1つに描く。 */
const cellCap: Record<SweetKind, number> = {
  crumb: 1,
  sugar: 1,
  bonbon: 4,
  chocolate: 9,
  rollcake: 6,
  wholecake: 6,
  watermelon: 6,
  candyhouse: 6,
};
/** 手持ちの大きさ（Tasks.ColonySize = 0〜7）の順。サーバーの domain/colony.SWEET_LABELS と同じ並び。 */
export const kindBySize: SweetKind[] = [
  "crumb",
  "sugar",
  "bonbon",
  "chocolate",
  "rollcake",
  "wholecake",
  "watermelon",
  "candyhouse",
];

/**
 * お菓子の絵の寸法（お菓子の中心からの距離）。sweetArt.ts の絵と scene.ts の札に合わせる。
 * half = 横幅の半分、ground = 手前の地面（アリが立つ高さ）、lift = 期日の札の高さ、name = 名前を書く高さ。
 */
export const sweetFrame: Record<SweetKind, { half: number; ground: number; lift: number; name: number }> = {
  crumb: { half: 18, ground: 8, lift: -54, name: 29 },
  sugar: { half: 25, ground: 10, lift: -54, name: 29 },
  bonbon: { half: 58, ground: 16, lift: -60, name: 40 },
  chocolate: { half: 80, ground: 22, lift: -82, name: 56 },
  rollcake: { half: 96, ground: 30, lift: -90, name: 58 },
  wholecake: { half: 100, ground: 40, lift: -100, name: 68 },
  watermelon: { half: 112, ground: 46, lift: -110, name: 72 },
  candyhouse: { half: 114, ground: 68, lift: -136, name: 88 },
};

/** 紋章（scene.ts の badges。アリの頭上 50）が札にかからない横幅。札（"!  残り12時間" まで）の半分 + 紋章3つ分。 */
const BADGE_CLEAR_X = 56;
/** アリの足元から紋章の上端まで（scene.ts の badges と同じ高さ + 紋章の半径）。 */
const BADGE_TOP = 55;

/**
 * お菓子のまわりでアリが立つ場所（お菓子の中心からの差）。eat = 食べている、wait = 待っている、carry = 運び出す前。
 * 寄ると、アリの頭上に所属チームの紋章が出る。紋章が期日の札（残り○日）にかからないよう、
 * アリはお菓子の横と手前にだけ立たせ、札の真下に立つアリは紋章が札より下に来るまで手前へ出す（2026-12-10 社長指摘）。
 */
export function standSpots(kind: SweetKind) {
  const f = sweetFrame[kind];
  const below = f.lift + 11 + 4 + BADGE_TOP; // 札の下端（進み具合の棒まで）より下に紋章を置ける足元の高さ
  const clear = (p: Point): Point => (Math.abs(p.x) < BADGE_CLEAR_X ? { x: p.x, y: Math.max(p.y, below) } : p);
  const side = f.half * 0.9 + 10;
  const eat = [
    { x: side, y: f.ground - 6 },
    { x: -side, y: f.ground - 6 },
    { x: 0, y: f.ground + 14 },
  ].map(clear);
  // 3匹目（手前）が左右のアリと重なるなら、さらに手前へ出す。
  if (Math.abs(eat[0].x) < 44 && Math.abs(eat[2].y - eat[0].y) < 24) eat[2] = { x: 0, y: eat[0].y + 26 };
  const wait = [
    { x: side + 46, y: f.ground + 4 },
    { x: -(side + 46), y: f.ground + 4 },
  ].map(clear);
  const carry = [
    { x: side + 22, y: f.ground - 14 },
    { x: -(side + 22), y: f.ground - 14 },
  ].map(clear);
  return { eat, wait, carry };
}

/** お菓子の区画（ケーキの切り分け・スイカの輪切り・お菓子の家の壁と屋根）1つ分。 */
export interface SweetRegion {
  state: BitState;
  /** 1階層目の子の番号。子が変わる所に割れ目を入れる。 */
  group: number;
  /** そのかけらが受け持つ最後の区画（食べているときは、ここにかじった跡を描く）。 */
  last: boolean;
}

/**
 * 大きなお菓子を区画に分け、かけら（末端）へ割り当てる。板チョコの升（chocolateSquares）と同じ考え方。
 * かけらが base 個以下なら base 個の区画を前から順に同じくらいずつ受け持つ。base を超えたら1かけら1区画、
 * max を超えたら隣どうしをまとめる（squash と同じ決まり: 全部済み → 欠け、どれか着手 → 着手）。
 */
export function sweetRegions(groups: BitState[][], base: number, max: number): SweetRegion[] {
  const cells = groups.flatMap((group, g) => group.map((state) => ({ group: g, state })));
  if (!cells.length) cells.push({ group: 0, state: "open" });
  if (cells.length > max) {
    return Array.from({ length: max }, (_, i) => {
      const part = cells.slice(Math.floor((i * cells.length) / max), Math.floor(((i + 1) * cells.length) / max));
      const state: BitState = part.every((c) => c.state === "done")
        ? "done"
        : part.some((c) => c.state === "active")
          ? "active"
          : "open";
      return { state, group: part[0].group, last: true };
    });
  }
  const total = Math.max(base, cells.length);
  const regions: SweetRegion[] = [];
  cells.forEach((cell, i) => {
    const count = Math.floor(total / cells.length) + (i < total % cells.length ? 1 : 0);
    for (let k = 0; k < count; k++) regions.push({ state: cell.state, group: cell.group, last: k === count - 1 });
  });
  return regions;
}

export interface SweetBits {
  /** 1階層目の子ごとの、描くかけらの状態。角砂糖は子1つ = かけら1つ。 */
  groups: BitState[][];
  leaves: number;
  done: number;
  active: number;
}

export interface SweetPlan {
  root: Task;
  kind: SweetKind;
  bits: SweetBits;
  leafIds: string[];
  /** 担当者ごとの関わり方。着手中・未着手のみ・完了のみ。 */
  eaters: string[];
  waiters: string[];
  carriers: string[];
  finished: boolean;
}

export interface DistrictPlan {
  root: Task;
  sweets: SweetPlan[];
}

// lib/wbsLocalOrder.ts の compareTaskForWbsOrder と同じ順序。
// node のテストランナーは拡張子なしの実行時 import を解決できないため、ここに複製している。
export function compareWbs(a: Task, b: Task): number {
  if (a.WbsSortOrder != null || b.WbsSortOrder != null) {
    if (a.WbsSortOrder == null) return 1;
    if (b.WbsSortOrder == null) return -1;
    if (a.WbsSortOrder !== b.WbsSortOrder) return a.WbsSortOrder - b.WbsSortOrder;
  }
  if (a.EndDate !== b.EndDate) return (a.EndDate ?? "").localeCompare(b.EndDate ?? "");
  if (a.CreateDate !== b.CreateDate) return (a.CreateDate ?? "").localeCompare(b.CreateDate ?? "");
  if (a.Name !== b.Name) return a.Name < b.Name ? -1 : 1;
  return a.Id < b.Id ? -1 : a.Id > b.Id ? 1 : 0;
}

export function kindForHeight(height: number, placedSize?: number | null): SweetKind {
  // 深さから決まるのは板チョコ（3）まで。それより大きいお菓子は手持ちから置いたときだけ（ColonySize 4〜7）。
  const fromHeight = Math.max(0, Math.min(3, height));
  const placed = placedSize == null ? 0 : Math.max(0, Math.min(kindBySize.length - 1, Math.round(placedSize)));
  return kindBySize[Math.max(fromHeight, placed)];
}

function stateOf(task: Task, timer: ActiveTimer | null | undefined): BitState {
  if (task.Status === "Completion" || task.Status === "Abort") return "done";
  if (task.Status === "DuringStart" || task.Id === timer?.TaskId) return "active";
  return "open";
}

/** 多すぎる末端を cap 個のかけらにまとめる。全部済み → 欠け、どれか着手 → 着手、それ以外 → 残り。 */
export function squash(states: BitState[], cap: number): BitState[] {
  if (states.length <= cap) return states;
  return Array.from({ length: cap }, (_, i) => {
    const part = states.slice(Math.floor((i * states.length) / cap), Math.floor(((i + 1) * states.length) / cap));
    if (part.every((s) => s === "done")) return "done";
    return part.some((s) => s === "active") ? "active" : "open";
  });
}

/** framed = 利用者が枠を置いたエリア。子が無くても、それ自体をお菓子にしない（空のエリア）。 */
export function planSweets(tasks: Task[], timer?: ActiveTimer | null, framed: Set<string> = new Set()) {
  const visible = tasks.filter((task) => !task.IQuavisSyncExcluded);
  const byId = new Map(visible.map((task) => [task.Id, task]));
  const children = new Map<string | null, Task[]>();
  for (const task of visible) {
    const key = task.ParentTaskId && byId.has(task.ParentTaskId) ? task.ParentTaskId : null;
    const list = children.get(key) ?? [];
    list.push(task);
    children.set(key, list);
  }
  for (const list of children.values()) list.sort(compareWbs);
  const kids = (id: string) => children.get(id) ?? [];
  const parentIds = new Set([...children.keys()].filter((key): key is string => key !== null));
  const heights = new Map<string, number>();
  const heightOf = (id: string, guard = 0): number => {
    const cached = heights.get(id);
    if (cached !== undefined) return cached;
    let h = 0;
    // 親子が循環していても止まるように深さを打ち切る。
    if (guard < 64) for (const child of kids(id)) h = Math.max(h, heightOf(child.Id, guard + 1) + 1);
    heights.set(id, h);
    return h;
  };
  const leavesOf = (task: Task, guard = 0): Task[] =>
    !kids(task.Id).length || guard > 8 ? [task] : kids(task.Id).flatMap((child) => leavesOf(child, guard + 1));

  function plan(root: Task): SweetPlan {
    const kind = kindForHeight(heightOf(root.Id), root.ColonySize);
    const firsts = kids(root.Id).length ? kids(root.Id) : [root];
    const leaves = leavesOf(root);
    const groups = firsts.map((first) =>
      squash(
        leavesOf(first).map((leaf) => stateOf(leaf, timer)),
        cellCap[kind],
      ),
    );
    const states = leaves.map((leaf) => stateOf(leaf, timer));
    const owners = (wanted: BitState) =>
      new Set(leaves.filter((_, i) => states[i] === wanted).flatMap((leaf) => (leaf.AssigneeUserId ? [leaf.AssigneeUserId] : [])));
    const active = owners("active"),
      open = owners("open"),
      done = owners("done");
    const sorted = (set: Set<string>) => [...set].sort();
    const doneCount = states.filter((s) => s === "done").length;
    return {
      root,
      kind,
      bits: {
        groups: groups.slice(0, maxSplit),
        leaves: leaves.length,
        done: doneCount,
        active: states.filter((s) => s === "active").length,
      },
      leafIds: leaves.map((leaf) => leaf.Id),
      eaters: sorted(active),
      waiters: sorted(new Set([...open].filter((id) => !active.has(id)))),
      carriers: sorted(new Set([...done].filter((id) => !active.has(id) && !open.has(id)))),
      finished: doneCount === leaves.length,
    };
  }

  // 一番上のタスクごとに区画（エリア）を作る。エリアの下の仕事を1つずつお菓子にし、
  // 深さ3を超える仕事はたどって、深さ3以内に収まる部分木をお菓子にする。
  // 子のない一番上のタスクは、それ自体を1つのお菓子として区画に置く。
  // ただし巣の外で枠を置いたエリアは、まだお菓子が無いだけなので空のエリアにする（2026-11-28）。
  const districts: DistrictPlan[] = [];
  for (const top of children.get(null) ?? []) {
    const sweets: SweetPlan[] = [];
    const visit = (task: Task, guard: number) => {
      if (heightOf(task.Id) <= 3 || guard > 64) sweets.push(plan(task));
      else for (const child of kids(task.Id)) visit(child, guard + 1);
    };
    if (kids(top.Id).length) for (const child of kids(top.Id)) visit(child, 1);
    else if (!framed.has(top.Id)) sweets.push(plan(top));
    districts.push({ root: top, sweets });
  }
  return { districts, parentIds };
}
