import type { Task } from "../types";
import type { CrewAnt, Point } from "./model";

// 采配: アリをつかんでお菓子へ運ぶ・外す（2026-12-08 社長要望）。
// サーバーの backend/app/tms_core/domain/colony.py（pieces_to_take / pieces_to_release / home_of）と同じ決まり。
// 最終判定はサーバー。ここは、ドラッグ中に落とせるお菓子を光らせることと、返事を待たずにアリを描くために使う。
// node のテストで実行時 import を避けるため、型の import だけにしている。

const TERMINAL = new Set(["Completion", "Abort"]);

/** お菓子のかけら（末端のタスク）。並びは WBS 順。 */
export interface Piece {
  id: string;
  assignee: string;
  status: string;
  actual: number;
  timing: boolean;
}

/** 采配で、聞かずに担当を動かせるかけら。未着手で、実績が無く、タイマーで計っていないものだけ。 */
export const pieceMovable = (p: Piece) => p.status === "NotStart" && p.actual <= 0 && !p.timing;
/**
 * 確かめたうえでなら実績ごと付け替えてよいかけら（2026-12-16 社長要望）。終わっていなくて、タイマーで計っていないもの。
 * 実績の記録も新しい担当へ移る（サーバーの repository.reassign_tasks_with_work）。付け替えられるのは係長以上。
 */
export const pieceTakeable = (p: Piece) => !TERMINAL.has(p.status) && !p.timing;
export const TAKEOVER_REFUSAL = "着手・実績のある仕事を付け替えられるのは係長以上です";

/** 係長以上は誰のアリでも動かせる。一般は自分のアリだけ。 */
export function canMoveAnt(assignOthers: boolean, actor: string, member: string) {
  return assignOthers || actor === member;
}
export const ANT_REFUSAL = "ほかの人のアリを動かせるのは係長以上です（一般は自分のアリだけ）";

/** 外した仕事を戻す人。候補（お菓子を置いた人 → エリアの担当 → 操作した人）のうち、本人でない最初の在籍者。 */
export function homeOf(member: string, candidates: (string | null | undefined)[], active: Set<string>) {
  for (const id of candidates) if (id && id !== member && active.has(id)) return id;
  return null;
}

export type TakeReason = "finished" | "already" | "locked" | "none" | "full";

/**
 * アリをお菓子へ落としたとき、その人に渡すかけら。
 * - 残りのかけらが1つ（割っていない）なら、それを渡す（前の担当から替わる）。
 * - 2つ以上なら、まだ誰にも渡していないかけら（戻す人 pool か、外したメンバーが持っている）を全部渡す。
 * - 全部渡し済みなら、いちばん多く（2つ以上）持っている人から1つ（その人の WBS 順で最後のもの）を分けてもらう。
 */
export function piecesToTake(
  pieces: Piece[],
  member: string,
  pool: string | null,
  active: Set<string>,
  takeOver = false,
): { pieces: Piece[]; reason: TakeReason | null } {
  const open = pieces.filter((p) => !TERMINAL.has(p.status));
  if (!open.length) return { pieces: [], reason: "finished" };
  const candidates = open.filter((p) => p.assignee !== member);
  if (!candidates.length) return { pieces: [], reason: "already" };
  const movable = candidates.filter(takeOver ? pieceTakeable : pieceMovable);
  if (open.length === 1) return movable.length ? { pieces: movable, reason: null } : { pieces: [], reason: "locked" };
  if (!movable.length) return { pieces: [], reason: "none" };
  const unclaimed = movable.filter((p) => p.assignee === pool || !active.has(p.assignee));
  if (unclaimed.length) return { pieces: unclaimed, reason: null };
  const held = new Map<string, Piece[]>();
  for (const p of movable) held.set(p.assignee, [...(held.get(p.assignee) ?? []), p]);
  const order = new Map(pieces.map((p, i) => [p.id, i]));
  let busiest: Piece[] = [];
  for (const own of held.values()) {
    const better =
      own.length > busiest.length ||
      (own.length === busiest.length && order.get(own[own.length - 1].id)! > order.get(busiest[busiest.length - 1].id)!);
    if (better) busiest = own;
  }
  if (busiest.length < 2) return { pieces: [], reason: "full" };
  // 実績ごと付け替えるときも、その人の未着手のかけらがあればそちらを分ける（確認を出さずに済む方）。
  const plain = busiest.filter(pieceMovable);
  const pick = plain.length ? plain : busiest;
  return { pieces: [pick[pick.length - 1]], reason: null };
}

/** まず未着手だけで決め、渡せなければ着手・実績のあるかけらも入れて決め直す（サーバーの pieces_to_take_or_over）。 */
export function piecesToTakeOrOver(pieces: Piece[], member: string, pool: string | null, active: Set<string>) {
  const result = piecesToTake(pieces, member, pool, active);
  if (result.reason === "locked" || result.reason === "none" || result.reason === "full")
    return piecesToTake(pieces, member, pool, active, true);
  return result;
}

/** 実績ごと付け替える前に聞く文。サーバー（domain/colony.py の takeover_question）と同じ文面。 */
export function takeoverQuestion(label: string, memberName: string, worked: Piece[], nameOf: (id: string) => string) {
  const minutes = new Map<string, number>();
  for (const p of worked) minutes.set(p.assignee, (minutes.get(p.assignee) ?? 0) + Math.max(0, p.actual));
  const parts = [...minutes].map(([id, total]) => (total > 0 ? `${nameOf(id)}の実績${total}分` : `${nameOf(id)}の着手済みの仕事`));
  return `${label}には${parts.join("と")}があります。実績ごと${memberName}に付け替えますか？`;
}

/** お菓子のまわりのアリを外へ離したとき、外すかけらと、着手済みで本人に残すかけらの数。 */
export function piecesToRelease(pieces: Piece[], member: string) {
  const mine = pieces.filter((p) => p.assignee === member && !TERMINAL.has(p.status));
  if (!mine.length) return { pieces: [] as Piece[], kept: 0, reason: "nothing" as const };
  const movable = mine.filter(pieceMovable);
  if (!movable.length) return { pieces: [] as Piece[], kept: mine.length, reason: "locked" as const };
  return { pieces: movable, kept: mine.length - movable.length, reason: null };
}

/** 落とせない理由。サーバー（services/colony.py の _take_refusal）と同じ文面。 */
export function takeRefusal(reason: TakeReason, label: string, memberName: string, pieces: Piece[], nameOf: (id: string) => string) {
  if (reason === "finished") return `${label}はもう食べ終わっています`;
  if (reason === "already") return `${label}はもう${memberName}の担当です`;
  // 着手・実績のあるかけらは確かめたうえで付け替える（2026-12-16）ので、ここで断るのはタイマーで計っているものだけ。
  if (reason === "locked") {
    const piece = pieces.find((p) => !TERMINAL.has(p.status));
    const holder = piece ? nameOf(piece.assignee) : "だれか";
    return `${label}は${holder}がタイマーで計っています。計測中の仕事は付け替えません`;
  }
  if (reason === "none") return `${label}の残りのかけらはタイマーで計っている最中です。計測中の仕事は付け替えません`;
  return `${label}の残りのかけらは1人1つずつ担当しています。割ってかけらを増やしてください`;
}

// lib/wbsLocalOrder.ts（liveModel.ts の compareWbs）と同じ順序。node のテストで実行時 import を避けるため複製している。
function compareWbs(a: Task, b: Task): number {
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

/** 采配を判断するための、タスクの親子表。ドラッグを始めるたびに作る。 */
export function crewIndex(tasks: Task[]) {
  const visible = tasks.filter((t) => !t.IQuavisSyncExcluded);
  const byId = new Map(visible.map((t) => [t.Id, t]));
  const children = new Map<string, Task[]>();
  for (const t of visible)
    if (t.ParentTaskId && byId.has(t.ParentTaskId)) children.set(t.ParentTaskId, [...(children.get(t.ParentTaskId) ?? []), t]);
  for (const list of children.values()) list.sort(compareWbs);
  const topOf = (id: string) => {
    let current = byId.get(id);
    for (let guard = 0; current?.ParentTaskId && byId.has(current.ParentTaskId) && guard < 256; guard++)
      current = byId.get(current.ParentTaskId);
    return current;
  };
  return { byId, children, topOf };
}
export type CrewIndex = ReturnType<typeof crewIndex>;

/** お菓子（ルートのタスク）のかけらを WBS 順に。 */
export function sweetPieces(index: CrewIndex, rootId: string, timing: Set<string>): Piece[] {
  const leaves: Task[] = [];
  const walk = (task: Task, guard: number) => {
    const kids = index.children.get(task.Id) ?? [];
    if (!kids.length || guard > 8) leaves.push(task);
    else for (const kid of kids) walk(kid, guard + 1);
  };
  const root = index.byId.get(rootId);
  if (root) walk(root, 0);
  return leaves.map((t) => ({
    id: t.Id,
    assignee: t.AssigneeUserId ?? "",
    status: t.Status,
    actual: Math.max(0, t.ActualManHour || 0),
    timing: timing.has(t.Id),
  }));
}

export interface AntMove {
  member: string;
  /** つまんだアリがいたお菓子。巣のまわりのアリなら null。 */
  from: string | null;
  /** 落としたお菓子。お菓子の外（地面・巣）なら null。 */
  to: string | null;
}
export interface CrewContext {
  actor: string;
  /** 着手・実績のある仕事を実績ごと付け替えられる（係長以上）。 */
  takeOver: boolean;
  active: Set<string>;
  /** タイマーで計っているタスク。 */
  timing: Set<string>;
  nameOf: (id: string) => string;
  sweetName: (id: string) => string;
}
export type AntMovePlan =
  | { ok: false; reason: string }
  | {
      ok: true;
      /** タスクID → 新しい担当者。 */
      changes: Record<string, string>;
      released: string[];
      kept: number;
      home: string | null;
      taken: { id: string; from: string }[];
      /** 実績ごと付け替えるかけら。空でなければ、送る前に「はい／いいえ」で確かめる（question がその文）。 */
      worked: Piece[];
      question: string | null;
    };

/** アリを動かしたときに起きること。サーバーの ColonyService.move_ant と同じ順で判断する。 */
export function planAntMove(index: CrewIndex, ctx: CrewContext, move: AntMove): AntMovePlan {
  const { member, from, to } = move;
  if (from === to) return { ok: true, changes: {}, released: [], kept: 0, home: null, taken: [], worked: [], question: null };
  const label = (id: string) => `「${ctx.sweetName(id)}」`;
  const homeFor = (rootId: string) =>
    homeOf(member, [index.byId.get(rootId)?.CreatorUserId, index.topOf(rootId)?.AssigneeUserId, ctx.actor], ctx.active);
  const changes: Record<string, string> = {};
  let released: string[] = [];
  let kept = 0;
  let home: string | null = null;
  if (from) {
    const result = piecesToRelease(sweetPieces(index, from, ctx.timing), member);
    if (result.reason === "nothing") return { ok: false, reason: `${ctx.nameOf(member)}は${label(from)}の担当ではありません` };
    if (result.reason === "locked")
      return { ok: false, reason: `${ctx.nameOf(member)}は${label(from)}に着手しています。着手済み・実績のある仕事は外せません` };
    home = homeFor(from);
    if (!home)
      return {
        ok: false,
        reason: `${label(from)}の仕事を戻す人がいません（置いた人・エリアの担当・操作した人がみな${ctx.nameOf(member)}です）`,
      };
    for (const p of result.pieces) changes[p.id] = home;
    released = result.pieces.map((p) => p.id);
    kept = result.kept;
  }
  const taken: { id: string; from: string }[] = [];
  let worked: Piece[] = [];
  let question: string | null = null;
  if (to) {
    const pieces = sweetPieces(index, to, ctx.timing).map((p) => ({ ...p, assignee: changes[p.id] ?? p.assignee }));
    const result = piecesToTakeOrOver(pieces, member, homeFor(to), ctx.active);
    if (result.reason) return { ok: false, reason: takeRefusal(result.reason, label(to), ctx.nameOf(member), pieces, ctx.nameOf) };
    worked = result.pieces.filter((p) => !pieceMovable(p));
    if (worked.length) {
      if (!ctx.takeOver) return { ok: false, reason: TAKEOVER_REFUSAL };
      question = takeoverQuestion(label(to), ctx.nameOf(member), worked, ctx.nameOf);
    }
    for (const p of result.pieces) {
      taken.push({ id: p.id, from: p.assignee });
      changes[p.id] = member;
    }
  }
  return { ok: true, changes, released, kept, home, taken, worked, question };
}

/**
 * 動かした後の一言（トースト）。外したときは仕事が誰に戻ったかを必ず添える（別のアリが現れても驚かないように）。
 * result はサーバーの返事（released / kept / home / taken）。index は動かす前のタスク。
 */
export function antMoveText(
  index: CrewIndex,
  ctx: CrewContext,
  move: AntMove,
  result: {
    kept: number;
    home: string | null;
    taken: { id: string; from: string }[];
    /** 実績ごと付け替えたかけらと、移した実績（分）。 */
    tookOver?: { id: string; minutes: number }[];
  },
) {
  const who = ctx.nameOf(move.member);
  const kept = result.kept ? `（着手中の${result.kept}つは${who}のまま）` : "";
  const back = result.home ? `仕事は${ctx.nameOf(result.home)}に戻ります` : "";
  const fromName = move.from ? `「${ctx.sweetName(move.from)}」` : "";
  if (!move.to) return `${who}を${fromName}から外しました。${back}${kept}`;
  const name = `「${ctx.sweetName(move.to)}」`;
  if (move.from) return `${who}を${fromName}から${name}へ移しました。${fromName}の${back}${kept}`;
  const pool = homeOf(
    move.member,
    [index.byId.get(move.to)?.CreatorUserId, index.topOf(move.to)?.AssigneeUserId, ctx.actor],
    ctx.active,
  );
  const whole = sweetPieces(index, move.to, ctx.timing).filter((p) => !TERMINAL.has(p.status)).length === 1;
  const first = result.taken[0];
  const moved = result.tookOver?.reduce((sum, t) => sum + t.minutes, 0) ?? 0;
  if (result.tookOver?.length && whole && first)
    return `${name}の担当を${ctx.nameOf(first.from)}から${who}に替えました（実績${moved}分も${who}へ移しました）`;
  if (result.tookOver?.length && first && result.taken.length === 1)
    return `${name}のかけらを1つ${ctx.nameOf(first.from)}から${who}へ移しました（実績${moved}分も一緒に）`;
  // まだ誰にも渡していないかけらでなく、誰かが持っていたかけらなら、誰からかを添える。
  const previous = first && first.from !== pool && ctx.active.has(first.from) ? ctx.nameOf(first.from) : null;
  if (whole) return previous ? `${name}の担当を${previous}から${who}に替えました` : `${name}を${who}の担当にしました`;
  if (previous && result.taken.length === 1) return `${name}のかけらを1つ${previous}から${who}へ分けました`;
  return `${name}のかけら${result.taken.length}つを${who}の担当にしました`;
}

// ---- 巣のまわりのアリ（割り当てられる人の一覧） ----

/** 1匹分の場所。名前の札（6文字ほど）が隣と重ならない幅と、体と札が上下で重ならない高さ。 */
export const ROSTER_CELL = { w: 60, h: 46 };

/**
 * 在籍者全員を巣の入口のまわりに1匹ずつ並べる場所。互い違いの格子を、巣の正面（手前）から近い順に埋める。
 * 巣の入口のまわり（エリアを置かない範囲、domain/colony.py の NEST_ZONE）に収まるのは30匹ほど。
 * それより多ければ、全体を一回り広げる（重ねて読めなくするより、外へはみ出す方がよい）。
 */
export function nestRoster(count: number): Point[] {
  const { w, h } = ROSTER_CELL;
  let cells: Point[] = [];
  for (let grow = 0; cells.length < count && grow < 40; grow++) {
    cells = [];
    const bx = 202 + grow * w,
      top = -106 - grow * h,
      bottom = 150 + grow * h;
    for (let row = 0; bottom - row * h >= top; row++) {
      const y = bottom - row * h;
      // 互い違い: 偶数行は 0, ±w, ±2w …、奇数行は ±w/2, ±3w/2 …
      const half = row % 2 ? 0.5 : 0;
      for (let i = 0; (i + half) * w <= bx; i++) {
        for (const x of i + half ? [-(i + half) * w, (i + half) * w] : [0]) {
          // 巣の穴とふちの上には立たせない（入口をクリックできるように）。
          if (Math.hypot((x - 2) / 132, (y - 34) / 54) >= 1) cells.push({ x, y });
        }
      }
    }
  }
  const key = (p: Point) => Math.hypot(p.x / 1.45, p.y - 34) - (p.y > 34 ? 10 : 0);
  return cells.sort((a, b) => key(a) - key(b) || a.x - b.x).slice(0, count);
}

export interface RosterAnt {
  owner: string;
  point: Point;
  /** 吹き出しの「いま」。担当しているお菓子の数。 */
  doing: string;
}

/** 巣のまわりのアリ。並びは呼ぶ側が決める（役職の高い順など）。いまの担当は crew から数える。 */
export function rosterAnts(owners: string[], crew: CrewAnt[]): RosterAnt[] {
  const spots = nestRoster(owners.length);
  const busy = new Map<string, Set<string>>();
  for (const a of crew) if (a.mode !== "carry") busy.set(a.owner, (busy.get(a.owner) ?? new Set()).add(a.food));
  return owners.map((owner, i) => {
    const n = busy.get(owner)?.size ?? 0;
    return { owner, point: spots[i], doing: n ? `お菓子${n}つを担当` : "手すき（担当なし）" };
  });
}
