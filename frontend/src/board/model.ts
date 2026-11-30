// 管理ボード（/board）の集計。サーバーの行から、粒度ごとの一覧・推移・見込みを作る純粋関数。
// node のテストから直接読むので、実行時の import は持たない（型だけ）。

export type PeriodKey = "week" | "month" | "quarter";
export type State = "ok" | "warn" | "bad" | "done";

export interface WorkResponse {
  Today: string;
  Holidays: string[];
  Fields: string[];
  Tasks: unknown[][];
  Users: Record<string, string>;
}
export interface PersonData {
  Id: string;
  Name: string;
  Role: string;
  Teams: string[];
  Cap: number[];
  Worked: (number | null)[];
  Planned: (number | null)[];
  Output: number[];
  Speed: Record<PeriodKey, number>;
  Teach: Record<PeriodKey, number>;
}
export interface PeopleResponse {
  Weeks: string[];
  Now: number;
  Periods: Record<PeriodKey, number[]>;
  ViewerRole: string;
  People: PersonData[];
  Teams: { Id: string; Name: string; Members: string[] }[];
}

// ---- 日付（UTC の日数で数える） ----

const DAY = 86400000;
export function dayNumber(iso: string | null | undefined): number {
  if (!iso) return NaN;
  const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
  const value = Date.UTC(y, (m || 1) - 1, d || 1);
  return Number.isFinite(value) ? Math.floor(value / DAY) : NaN;
}
export function isoOf(day: number) {
  return new Date(day * DAY).toISOString().slice(0, 10);
}
export function monthDay(day: number) {
  const x = new Date(day * DAY);
  return `${x.getUTCMonth() + 1}/${x.getUTCDate()}`;
}
const dow = (n: number) => (((n + 4) % 7) + 7) % 7;
const weekday = (n: number) => dow(n) !== 0 && dow(n) !== 6;

/** a〜b（両端を含む）の稼働日を数える関数。土日と休日を除く。 */
export function workdayCounter(holidays: string[]) {
  const off = [...new Set(holidays.map(dayNumber))].filter((n) => Number.isFinite(n) && weekday(n)).sort((a, b) => a - b);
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
  return (a: number, b: number) => {
    if (!(b >= a)) return 0;
    const days = b - a + 1;
    const weeks = Math.floor(days / 7);
    let count = weeks * 5;
    for (let i = 0; i < days % 7; i++) if (weekday(a + weeks * 7 + i)) count++;
    return count - (firstAtOrAfter(b + 1) - firstAtOrAfter(a));
  };
}

// ---- 仕事の木 ----

export interface WorkNode {
  id: string;
  parent: string | null;
  name: string;
  assignee: string;
  start: number;
  end: number;
  /** 自分の見積（分）。末端の重みに使う。 */
  assigned: number;
  /** 下の仕事の見積の合計（中止を除く。サーバーの集計） */
  est: number;
  /** 下の仕事の実績の合計（分。サーバーの集計） */
  actualTotal: number;
  status: string;
  /** 実際の進み具合（サーバーの進捗率。WBS と同じ数字） */
  progress: number;
  completedOn: number;
  firstWork: number;
  order: number;
  depth: number;
  children: string[];
}

export interface WorkTree {
  nodes: Map<string, WorkNode>;
  roots: string[];
  today: number;
  maxDepth: number;
  count: (a: number, b: number) => number;
  users: Record<string, string>;
  /** 末端の仕事に見積が1つも無い（進み具合は件数で数える）。 */
  noEstimates: boolean;
}

export function buildWorkTree(data: WorkResponse): WorkTree {
  const f = Object.fromEntries(data.Fields.map((name, i) => [name, i]));
  const nodes = new Map<string, WorkNode>();
  for (const row of data.Tasks) {
    const get = (k: string) => row[f[k]];
    const node: WorkNode = {
      id: String(get("Id")),
      parent: (get("ParentId") as string | null) ?? null,
      name: String(get("Name") ?? ""),
      assignee: String(get("AssigneeId") ?? ""),
      start: dayNumber(get("Start") as string),
      end: dayNumber(get("End") as string),
      assigned: Number(get("Assigned")) || 0,
      est: Number(get("Est")) || 0,
      actualTotal: Number(get("ActualTotal")) || 0,
      status: String(get("Status") ?? "NotStart"),
      progress: Math.max(0, Math.min(100, Number(get("Progress")) || 0)),
      completedOn: dayNumber(get("CompletedOn") as string | null),
      firstWork: dayNumber(get("FirstWork") as string | null),
      order: Number(get("Order") ?? 0) || 0,
      depth: 1,
      children: [],
    };
    if (node.end < node.start) node.end = node.start;
    nodes.set(node.id, node);
  }
  const roots: string[] = [];
  for (const node of nodes.values()) {
    // 親が同期対象外などで見えないときは、一番上として扱う
    if (node.parent && nodes.has(node.parent)) nodes.get(node.parent)!.children.push(node.id);
    else roots.push(node.id);
  }
  const byOrder = (a: string, b: string) => {
    const x = nodes.get(a)!,
      y = nodes.get(b)!;
    return x.order - y.order || x.name.localeCompare(y.name, "ja");
  };
  roots.sort(byOrder);
  let maxDepth = 1;
  const stack = roots.map((id) => [id, 1] as [string, number]);
  while (stack.length) {
    const [id, depth] = stack.pop()!;
    const node = nodes.get(id)!;
    node.depth = depth;
    maxDepth = Math.max(maxDepth, depth);
    node.children.sort(byOrder);
    for (const child of node.children) if (depth < 64) stack.push([child, depth + 1]);
  }
  const noEstimates = ![...nodes.values()].some((n) => !n.children.length && n.status !== "Abort" && (n.est || n.assigned) > 0);
  return { nodes, roots, today: dayNumber(data.Today), maxDepth, count: workdayCounter(data.Holidays), users: data.Users, noEstimates };
}

/** 下の末端の仕事（中止を除く）。末端そのものなら自分。 */
export function leavesOf(tree: WorkTree, id: string): WorkNode[] {
  const out: WorkNode[] = [];
  const stack = [id];
  let guard = 0;
  while (stack.length && guard++ < 200000) {
    const node = tree.nodes.get(stack.pop()!)!;
    if (!node) continue;
    if (node.children.length) stack.push(...node.children);
    else if (node.status !== "Abort") out.push(node);
  }
  return out;
}

/** 今日の終わりまでに進んでいるはずの割合（0〜100）。着手日〜期日の稼働日のうち過ぎた割合。今日は終わったものとして数える。 */
export function leafPlan(tree: WorkTree, leaf: WorkNode, t: number) {
  if (!Number.isFinite(leaf.start) || !Number.isFinite(leaf.end)) return 0;
  if (t < leaf.start) return 0;
  if (t >= leaf.end) return 100;
  const total = tree.count(leaf.start, leaf.end);
  if (total <= 0) return (100 * (t - leaf.start + 1)) / (leaf.end - leaf.start + 1);
  return (100 * tree.count(leaf.start, t)) / total;
}

/**
 * その日の進み具合（0〜100）。今日はサーバーの進捗率そのもの。
 * 過去は、働き始めた日（タイマーの記録が無ければ着手日）から完了日（未完了は今日）まで均して戻す。
 * 日々の進捗の記録が無いため（会社のデータは実績が iQUAVIS から来る）の近似。
 */
export function leafActual(tree: WorkTree, leaf: WorkNode, t: number) {
  const now = leaf.progress;
  if (t >= tree.today) return now;
  const from = Number.isFinite(leaf.firstWork) ? leaf.firstWork : leaf.start;
  const done = leaf.status === "Completion";
  const to = done ? (Number.isFinite(leaf.completedOn) ? leaf.completedOn : Math.min(leaf.end, tree.today)) : tree.today;
  if (t >= to) return now;
  if (!(to > from) || t <= from) return 0;
  return (now * (t - from)) / (to - from);
}

export interface Summary {
  id: string;
  name: string;
  est: number;
  plan: number;
  actual: number;
  gap: number;
  ev: number;
  ac: number;
  eff: number;
  overdue: number;
  done: boolean;
  start: number;
  end: number;
  finish: number | null;
  slip: number;
  state: State;
  leaves: WorkNode[];
}

const weightOf = (leaf: WorkNode) => Math.max(0, leaf.est || leaf.assigned);
export function averageAt(tree: WorkTree, leaves: WorkNode[], t: number, f: (leaf: WorkNode, t: number) => number) {
  let sum = 0,
    weight = 0;
  for (const leaf of leaves) {
    const w = weightOf(leaf);
    sum += w * f(leaf, t);
    weight += w;
  }
  if (weight > 0) return sum / weight;
  // 見積が全部 0 のときは同じ重みで数える
  return leaves.length ? leaves.reduce((s, leaf) => s + f(leaf, t), 0) / leaves.length : 0;
}

/**
 * 1つのまとまり（エリア・2段目・仕事・全社）の数字。
 * 赤黄緑の決まり（2026-11-30 試作の値をそのまま採用）:
 * 要対応 = 予定より10pt以上遅れ、または期日すぎ。注意 = 5〜10pt遅れ、工数効率 0.88 未満、または期日すぎの仕事を含む。
 */
export function summarize(
  tree: WorkTree,
  base: { id: string; name: string; start: number; end: number; progress?: number; status?: string; actualTotal?: number },
  leaves: WorkNode[],
): Summary {
  const today = tree.today;
  const plan = averageAt(tree, leaves, today, (l, t) => leafPlan(tree, l, t));
  const computed = averageAt(tree, leaves, today, (l, t) => leafActual(tree, l, t));
  // 見積が1つも入っていないまとまりは、サーバーの進捗率が親自身の状態（完了=100、それ以外=0）にしかならない。
  // 子の完了がまったく反映されないので、その場合は仕事の件数で数えた値を使う（会社のデータは見積が空のことが多い）。
  const weighted = leaves.some((l) => weightOf(l) > 0);
  const actual = weighted ? base.progress ?? computed : computed;
  const ev = leaves.reduce((s, l) => s + (weightOf(l) * l.progress) / 100, 0);
  const ac = base.actualTotal ?? leaves.reduce((s, l) => s + l.actualTotal, 0);
  const eff = ac > 0 && ev > 0 ? ev / ac : 1;
  const overdue = leaves.filter((l) => l.end < today && l.status !== "Completion").length;
  const done = base.status === "Completion" || actual >= 99.5;
  const before = averageAt(tree, leaves, today - 28, (l, t) => leafActual(tree, l, t));
  const perWeek = (computed - before) / 4;
  const weeksLeft = Math.ceil((100 - actual) / Math.max(0.3, perWeek));
  const finish = done ? null : today + Math.min(52, weeksLeft) * 7;
  const end = Number.isFinite(base.end) ? base.end : today;
  const gap = actual - plan;
  const state: State = done
    ? "done"
    : gap <= -10 || end < today
      ? "bad"
      : gap <= -5 || eff < 0.88 || overdue > 0
        ? "warn"
        : "ok";
  return {
    id: base.id,
    name: base.name,
    est: leaves.reduce((s, l) => s + weightOf(l), 0),
    plan,
    actual,
    gap,
    ev,
    ac,
    eff,
    overdue,
    done,
    start: base.start,
    end,
    finish,
    slip: finish === null ? 0 : Math.round((finish - end) / 7),
    state,
    leaves,
  };
}

export function summarizeNode(tree: WorkTree, id: string): Summary {
  const node = tree.nodes.get(id)!;
  return summarize(tree, node, leavesOf(tree, id));
}

/** 全社（または絞った範囲）を1つのまとまりとして数える。 */
export function summarizeAll(tree: WorkTree, name: string, roots: string[]): Summary {
  const leaves = roots.flatMap((id) => leavesOf(tree, id));
  const starts = roots.map((id) => tree.nodes.get(id)!.start).filter(Number.isFinite);
  const ends = roots.map((id) => tree.nodes.get(id)!.end).filter(Number.isFinite);
  return summarize(
    tree,
    { id: "all", name, start: Math.min(...starts, tree.today), end: Math.max(...ends, tree.today) },
    leaves,
  );
}

/** 週ごとの「予定との差」（pt）。dates は日付（日数）。 */
export function gapSeries(tree: WorkTree, s: Summary, dates: number[]) {
  return dates.map(
    (t) =>
      averageAt(tree, s.leaves, t, (l, d) => leafActual(tree, l, d)) -
      averageAt(tree, s.leaves, t, (l, d) => leafPlan(tree, l, d)),
  );
}

/** その段にある仕事。depth = 0 は末端の仕事すべて。 */
export function nodesAtDepth(tree: WorkTree, depth: number): WorkNode[] {
  const out: WorkNode[] = [];
  for (const node of tree.nodes.values()) {
    if (depth === 0 ? node.children.length === 0 : node.depth === depth) out.push(node);
  }
  return out;
}

export function isUnder(tree: WorkTree, node: WorkNode, ancestorId: string) {
  let current: WorkNode | undefined = node;
  let guard = 0;
  while (current && guard++ < 128) {
    if (current.id === ancestorId) return true;
    current = current.parent ? tree.nodes.get(current.parent) : undefined;
  }
  return false;
}

/** 親のたどり（一番上 › … › 直上）。 */
export function pathOf(tree: WorkTree, node: WorkNode) {
  const names: string[] = [];
  let current = node.parent ? tree.nodes.get(node.parent) : undefined;
  let guard = 0;
  while (current && guard++ < 128) {
    names.unshift(current.name);
    current = current.parent ? tree.nodes.get(current.parent) : undefined;
  }
  return names;
}

/** 見せる人が担当している仕事を含むか。「自分の部屋の仕事だけ」に使う。 */
export function touchedBy(tree: WorkTree, people: Set<string>) {
  const hit = new Set<string>();
  for (const node of tree.nodes.values()) {
    if (node.children.length || !people.has(node.assignee)) continue;
    let current: WorkNode | undefined = node;
    let guard = 0;
    while (current && !hit.has(current.id) && guard++ < 128) {
      hit.add(current.id);
      current = current.parent ? tree.nodes.get(current.parent) : undefined;
    }
  }
  return hit;
}

// ---- 人 ----

export interface PersonStat {
  id: string;
  name: string;
  sub: string;
  cap: number;
  worked: number;
  over: number;
  output: number;
  util: number;
  speed: number;
  teach: number;
  /** 週の負荷（稼働枠に対する割合）。今週は働いた分 + 残りの予定、先は予定。 */
  weekLoad: (i: number) => number | null;
  weekOutput: (i: number) => number;
}

const loadOf = (data: PeopleResponse, cap: number, worked: number | null, planned: number | null, i: number) => {
  if (cap <= 0) return null;
  const minutes = i < data.Now ? worked ?? 0 : i === data.Now ? (worked ?? 0) + (planned ?? 0) : planned ?? 0;
  return minutes / cap;
};

export function personStat(data: PeopleResponse, p: PersonData, period: PeriodKey, roleLabel = ""): PersonStat {
  const idx = data.Periods[period];
  let cap = 0,
    worked = 0,
    over = 0,
    output = 0;
  for (const i of idx) {
    const c = p.Cap[i] ?? 0,
      w = p.Worked[i] ?? 0;
    cap += c;
    worked += w;
    over += Math.max(0, w - c);
    output += p.Output[i] ?? 0;
  }
  return {
    id: p.Id,
    name: p.Name,
    sub: roleLabel,
    cap,
    worked,
    over,
    output,
    util: cap > 0 ? worked / cap : 0,
    speed: p.Speed[period] ?? 0,
    teach: p.Teach[period] ?? 0,
    weekLoad: (i) => loadOf(data, p.Cap[i] ?? 0, p.Worked[i] ?? null, p.Planned[i] ?? null, i),
    weekOutput: (i) => p.Output[i] ?? 0,
  };
}

export interface TeamStat extends PersonStat {
  count: number;
  perPerson: number;
}

/** 部屋の数字。人の数字を足し、成果量は1人あたりでも出す。速さは成果量で重み付けした平均。 */
export function teamStat(data: PeopleResponse, team: { Id: string; Name: string; Members: string[] }, period: PeriodKey): TeamStat {
  const people = data.People.filter((p) => team.Members.includes(p.Id));
  const stats = people.map((p) => personStat(data, p, period));
  const sum = (k: "cap" | "worked" | "over" | "output" | "teach") => stats.reduce((s, r) => s + r[k], 0);
  const n = Math.max(1, people.length);
  const output = sum("output");
  const weekSum = (f: (p: PersonData) => number | null, i: number) => people.reduce((s, p) => s + (f(p) ?? 0), 0);
  return {
    id: team.Id,
    name: team.Name,
    sub: `${people.length}人`,
    count: people.length,
    cap: sum("cap"),
    worked: sum("worked"),
    over: sum("over"),
    output,
    perPerson: output / n,
    util: sum("cap") > 0 ? sum("worked") / sum("cap") : 0,
    speed: output > 0 ? stats.reduce((s, r) => s + r.speed * r.output, 0) / output : 0,
    teach: sum("teach"),
    weekLoad: (i) => {
      const cap = weekSum((p) => p.Cap[i] ?? 0, i);
      return loadOf(data, cap, weekSum((p) => p.Worked[i], i), weekSum((p) => p.Planned[i], i), i);
    },
    weekOutput: (i) => weekSum((p) => p.Output[i] ?? 0, i) / n,
  };
}
