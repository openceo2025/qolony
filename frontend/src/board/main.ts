// 管理ボード（/board）。管理職に配る、通常の画面とは別の入口。
// 左で粒度（エリアの入れ子・部屋・人）を選び、中の一覧で選んだものを右のグラフで比べる。PC の1画面に収める。
import * as echarts from "echarts/core";
import { BarChart, CustomChart, LineChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, MarkAreaComponent, MarkLineComponent, TooltipComponent } from "echarts/components";
import { LabelLayout } from "echarts/features";
import { CanvasRenderer } from "echarts/renderers";
import { api } from "../api/client";
import type { User } from "../types";
import {
  buildWorkTree,
  gapSeries,
  isUnder,
  leavesOf,
  monthDay,
  dayNumber,
  nodesAtDepth,
  pathOf,
  personStat,
  summarize,
  summarizeAll,
  teamStat,
  touchedBy,
  type PeopleResponse,
  type PeriodKey,
  type PersonStat,
  type State,
  type Summary,
  type TeamStat,
  type WorkNode,
  type WorkResponse,
  type WorkTree,
} from "./model";
import "./board.css";

echarts.use([
  LineChart, BarChart, ScatterChart, CustomChart,
  GridComponent, TooltipComponent, LegendComponent, MarkLineComponent, MarkAreaComponent,
  LabelLayout, CanvasRenderer,
]);

const root = document.getElementById("board")!;
const USER_KEY = "qolony.board.user_id";
const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const store = {
  get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* 保存できなくても使える */ } },
};

// ---------- 状態 ----------

type Kind = "work" | "team" | "person";
interface Ctx {
  user: User;
  work: WorkResponse;
  people: PeopleResponse;
  tree: WorkTree;
  /** 見せる人（自分の部屋の人）が担当する仕事と、その上の仕事 */
  mine: Set<string>;
  loadedAt: Date;
}
let ctx: Ctx | null = null;
const memo = new Map<string, Summary>();
const S = {
  view: "d1",
  period: "month" as PeriodKey,
  range: "all" as "all" | "mine",
  parent: {} as Record<string, string | undefined>,
  onlyIssues: false,
  showDone: false,
  sel: {} as Record<string, string[]>,
  color: {} as Record<string, string>,
  sort: {
    work: { k: "gap", dir: 1 },
    person: { k: "util", dir: -1 },
    team: { k: "util", dir: -1 },
  } as Record<Kind, { k: string; dir: number }>,
};
const PERIOD_LABEL: Record<PeriodKey, string> = { week: "先週", month: "直近4週", quarter: "直近3か月" };
const HISTORY: Record<PeriodKey, number> = { week: 6, month: 9, quarter: 14 };
const ROLE_LABEL: Record<string, string> = { president: "社長", manager: "課長", chief: "係長", member: "一般" };
const SLOTS = ["--s1", "--s2", "--s3", "--s4", "--s5"];
const MAX_DEPTH_VIEWS = 6;

function viewKind(view: string): Kind {
  if (view === "teams") return "team";
  if (view === "people") return "person";
  return "work";
}
function viewLabel(view: string) {
  if (view === "all") return "全社";
  if (view === "leaf") return "仕事（末端）";
  if (view === "teams") return "部屋";
  if (view === "people") return "人";
  const depth = Number(view.slice(1));
  return depth === 1 ? "エリア" : `${depth}段目`;
}
function depthViews(tree: WorkTree) {
  return Array.from({ length: Math.min(tree.maxDepth, MAX_DEPTH_VIEWS) }, (_, i) => `d${i + 1}`);
}

// ---------- 一覧の中身 ----------

interface WorkRow extends Summary {
  sub: string;
  hasChildren: boolean;
  depth: number;
}
const summaryOf = (tree: WorkTree, node: WorkNode) => {
  let s = memo.get(node.id);
  if (!s) {
    s = summarize(tree, node, leavesOf(tree, node.id));
    memo.set(node.id, s);
  }
  return s;
};
function workRows(view: string, filtered = true): WorkRow[] {
  const c = ctx!;
  const tree = c.tree;
  const inRange = (n: WorkNode) => S.range === "all" || c.mine.has(n.id);
  if (view === "all") {
    const roots = tree.roots.filter((id) => inRange(tree.nodes.get(id)!));
    const key = `all:${S.range}`;
    let s = memo.get(key);
    if (!s) {
      s = summarizeAll(tree, S.range === "all" ? "会社全体" : "自分の部屋の仕事", roots);
      memo.set(key, s);
    }
    return [{ ...s, sub: `エリア ${roots.length}`, hasChildren: roots.length > 0, depth: 0 }];
  }
  let nodes = nodesAtDepth(tree, view === "leaf" ? 0 : Number(view.slice(1))).filter(inRange);
  const parent = S.parent[view];
  if (filtered && parent) nodes = nodes.filter((n) => isUnder(tree, n, parent));
  let rows: WorkRow[] = nodes.map((n) => {
    const s = summaryOf(tree, n);
    const path = pathOf(tree, n);
    const who = tree.users[n.assignee] ?? "";
    return {
      ...s,
      sub: [path.length ? path.slice(-2).join(" › ") : "", n.children.length ? "" : who].filter(Boolean).join(" · "),
      hasChildren: n.children.length > 0,
      depth: n.depth,
    };
  });
  if (!filtered) return rows;
  if (!S.showDone) rows = rows.filter((r) => r.state !== "done");
  if (S.onlyIssues) rows = rows.filter((r) => r.state === "bad" || r.state === "warn");
  return rows;
}
function personRows(): PersonStat[] {
  const c = ctx!;
  const teamNames = new Map(c.people.Teams.map((t) => [t.Id, t.Name]));
  return c.people.People.map((p) =>
    personStat(c.people, p, S.period, [p.Teams.map((t) => teamNames.get(t)).filter(Boolean).join("・"), ROLE_LABEL[p.Role] ?? ""].filter(Boolean).join(" · ")),
  );
}
function teamRows(): TeamStat[] {
  const c = ctx!;
  return c.people.Teams.map((t) => teamStat(c.people, t, S.period));
}
type AnyRow = WorkRow | PersonStat | TeamStat;
function rowsFor(view: string, filtered = true): AnyRow[] {
  const kind = viewKind(view);
  if (kind === "work") return workRows(view, filtered);
  return kind === "team" ? teamRows() : personRows();
}

// ---------- 選択（色はものに付ける。並べ替えや絞り込みで塗り替えない） ----------

function selected<T extends AnyRow>(view: string, rows: T[]): T[] {
  if (!S.sel[view]) {
    const kind = viewKind(view);
    const pick =
      kind === "work"
        ? [...(rows as WorkRow[])].filter((r) => r.state !== "done").sort((a, b) => a.gap - b.gap).slice(0, 3)
        : [...(rows as PersonStat[])].sort((a, b) => b.util - a.util).slice(0, 3);
    S.sel[view] = [];
    for (const r of pick) toggle(view, r.id, true);
  }
  const byId = new Map(rows.map((r) => [r.id, r]));
  return S.sel[view].filter((id) => byId.has(id)).map((id) => byId.get(id)!);
}
function toggle(view: string, id: string, quiet = false) {
  const list = (S.sel[view] ??= []);
  const at = list.indexOf(id);
  if (at >= 0) {
    list.splice(at, 1);
    delete S.color[view + id];
  } else {
    if (list.length >= SLOTS.length) {
      const old = list.shift()!;
      delete S.color[view + old];
    }
    const used = new Set(list.map((x) => S.color[view + x]));
    S.color[view + id] = SLOTS.find((s) => !used.has(s))!;
    list.push(id);
  }
  if (!quiet) {
    paintRows();
    renderView();
  }
}
const colorOf = (id: string) => S.color[S.view + id];

// ---------- 描く: 上・左 ----------

const STATUS: Record<State, [string, string]> = { ok: ["順調", "✓"], warn: ["注意", "!"], bad: ["要対応", "!!"], done: ["完了", "✓"] };
const mark = (st: State) => `<span class="chip ${st}" title="${STATUS[st][0]}" aria-label="${STATUS[st][0]}"><i aria-hidden="true">${STATUS[st][1]}</i></span>`;
const pct = (v: number) => `${Math.round(v)}%`;
const signed = (v: number) => `${v > 0.5 ? "+" : v < -0.5 ? "−" : "±"}${Math.abs(Math.round(v))}`;
const mh = (minutes: number) => `${(minutes / 60).toLocaleString("ja-JP", { maximumFractionDigits: minutes < 600 ? 1 : 0 })}MH`;
const hours = (minutes: number) => `${Math.round(minutes / 60)}h`;

function renderShell() {
  const c = ctx!;
  root.innerHTML = `
    <header class="bar">
      <h1><b>QOLONY</b>管理ボード</h1>
      <span class="who">${esc(c.user.Name)}</span><span class="muted">${esc(ROLE_LABEL[c.people.ViewerRole] ?? "")}</span>
      <button class="link-btn" type="button" data-logout>切り替え</button>
      <label>仕事
        <select id="f-range">
          <option value="all">全社</option>
          <option value="mine">自分の部屋の人の仕事</option>
        </select>
      </label>
      <label>期間
        <select id="f-period">
          <option value="week">先週</option>
          <option value="month">直近4週</option>
          <option value="quarter">直近3か月</option>
        </select>
      </label>
      <span class="grow"></span>
      ${database && !database.primary ? `<span class="trial-db" title="運用DB（${esc(database.primary_name)}）ではありません">DB: ${esc(database.name.replace(/\.db$/i, ""))}</span>` : ""}
      ${c.tree.noEstimates ? `<span class="muted" title="見積が入ると、見積で重み付けした進み具合（WBS と同じ数字）になります">見積が無いので、進み具合は仕事の件数で数えています</span>` : ""}
      <span class="muted" id="asof"></span>
      <button class="link-btn" type="button" data-reload>更新</button>
    </header>
    <div class="main">
      <nav class="panel nav" id="nav" aria-label="粒度"></nav>
      <section class="panel list" id="list" aria-label="一覧"></section>
      <section class="panel view" id="view" aria-label="比べるグラフ"></section>
    </div>`;
  (document.getElementById("f-range") as HTMLSelectElement).value = S.range;
  (document.getElementById("f-period") as HTMLSelectElement).value = S.period;
  const t = c.loadedAt;
  document.getElementById("asof")!.textContent = `${t.getMonth() + 1}/${t.getDate()} ${String(t.getHours()).padStart(2, "0")}:${String(t.getMinutes()).padStart(2, "0")} 時点`;
}

function renderNav() {
  const c = ctx!;
  const count = (v: string) => rowsFor(v, false).filter((r) => viewKind(v) !== "work" || (r as WorkRow).state !== "done" || S.showDone).length;
  const link = (v: string, depth = 0) =>
    `<a href="#${v}" aria-current="${S.view === v ? "page" : "false"}"><span><span class="depth" style="--d:${depth}"></span>${viewLabel(v)}</span><small>${count(v)}</small></a>`;
  const depths = depthViews(c.tree).map((v, i) => link(v, Math.min(i + 1, 4))).join("");
  document.getElementById("nav")!.innerHTML = `<h2>仕事</h2>${link("all")}${depths}${link("leaf", 1)}
    <h2>人</h2>${c.people.Teams.length ? link("teams") : ""}${link("people", c.people.Teams.length ? 1 : 0)}`;
}

// ---------- 描く: 中（一覧。行が多くても重くならないよう、見えている行だけ描く） ----------

const ROW_H = 40;
let listRows: AnyRow[] = [];
let listKind: Kind = "work";

function sortRows(rows: AnyRow[], kind: Kind) {
  const { k, dir } = S.sort[kind];
  const val = (r: AnyRow) => (r as unknown as Record<string, number | string>)[k] ?? 0;
  return [...rows].sort((a, b) => (k === "name" ? a.name.localeCompare(b.name, "ja") : Number(val(a)) - Number(val(b))) * dir);
}
function th(kind: Kind, k: string, label: string, num = true) {
  const s = S.sort[kind];
  const arrow = s.k === k ? (s.dir > 0 ? " ▲" : " ▼") : "";
  return `<th class="${num ? "num" : ""}" aria-sort="${s.k === k ? (s.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-sort="${kind}:${k}">${label}${arrow}</button></th>`;
}
function renderList() {
  const c = ctx!;
  const kind = viewKind(S.view);
  const rows = rowsFor(S.view);
  selected(S.view, rows);
  listKind = kind;
  listRows = sortRows(rows, kind);
  const parent = S.parent[S.view] ? c.tree.nodes.get(S.parent[S.view]!) : undefined;
  let head = `<h2>${viewLabel(S.view)}</h2><span class="muted">${rows.length}</span>`;
  if (parent)
    head += `<span class="crumb">› <b title="${esc(parent.name)}">${esc(parent.name)}</b><button class="x" type="button" data-unparent aria-label="絞り込みを外す">✕</button></span>`;
  if (kind === "work" && S.view !== "all")
    head += `<span class="toggles"><label class="toggle"><input type="checkbox" id="only-issues" ${S.onlyIssues ? "checked" : ""}>要対応・注意だけ</label><label class="toggle"><input type="checkbox" id="show-done" ${S.showDone ? "checked" : ""}>完了も出す</label></span>`;
  const cols =
    kind === "work"
      ? `<th></th><th></th>${th("work", "name", "名前", false)}${th("work", "actual", "進み具合")}${th("work", "gap", "差")}${th("work", "end", "期日")}${th("work", "slip", "見込み")}<th></th>`
      : `<th></th>${th(kind, "name", kind === "team" ? "部屋" : "名前", false)}${th(kind, "util", "稼働率")}${th(kind, "over", "残業")}${th(kind, kind === "team" ? "perPerson" : "output", kind === "team" ? "成果量/人" : "成果量")}${th(kind, "speed", "スピード")}${th(kind, "teach", "教育")}`;
  const empty =
    kind === "team"
      ? "部屋（チーム）がまだありません。巣の中で部屋を掘ると出ます。"
      : kind === "work" && !rows.length
        ? "ここに出す仕事はありません。"
        : "";
  // 列の幅を決めておき、長い名前は名前の列の中で省く（一覧が横にはみ出さないように）
  const widths = kind === "work" ? [24, 26, null, 112, 44, 50, 58, 30] : [24, null, 110, 50, 66, 54, 50];
  const colgroup = `<colgroup>${widths.map((w) => `<col${w ? ` style="width:${w}px"` : ""}>`).join("")}</colgroup>`;
  const list = document.getElementById("list")!;
  list.innerHTML = `<div class="list-head">${head}</div><div class="scroll" id="list-scroll"><table>${colgroup}<thead><tr>${cols}</tr></thead><tbody id="rows"></tbody></table>${empty && !rows.length ? `<p class="empty">${empty}</p>` : ""}</div>`;
  const scroll = document.getElementById("list-scroll")!;
  scroll.addEventListener("scroll", () => requestAnimationFrame(paintRows), { passive: true });
  paintRows();
}
function rowHtml(r: AnyRow, on: boolean) {
  const pick = `<td class="pick"><span class="swatch" style="${on ? `background:var(${colorOf(r.id)})` : ""}"></span></td>`;
  if (listKind === "work") {
    const w = r as WorkRow;
    const late = w.state === "bad" || w.state === "warn" ? w.state : "";
    const today = ctx!.tree.today;
    return `<tr class="${on ? "on" : ""}" data-pick="${esc(w.id)}" aria-selected="${on}">
      ${pick}<td class="st">${mark(w.state)}</td>
      <td class="name"><b title="${esc(w.name)}">${esc(w.name)}</b>${w.sub ? `<small title="${esc(w.sub)}">${esc(w.sub)}</small>` : ""}</td>
      <td class="num" title="実際 ${pct(w.actual)} / 予定 ${pct(w.plan)}"><span class="track"><span class="fill ${late}" style="width:${w.actual}%"></span><span class="tick" style="left:${w.plan}%"></span></span> ${pct(w.actual)}</td>
      <td class="num ${w.gap <= -5 ? "neg" : ""}">${signed(w.gap)}</td>
      <td class="num ${w.end < today && !w.done ? "neg" : ""}">${monthDay(w.end)}</td>
      <td class="num ${w.slip > 0 ? "neg" : ""}">${w.done ? "完了" : w.slip > 0 ? (w.slip >= 40 ? "未定" : `+${w.slip}週`) : "間に合う"}</td>
      <td>${w.hasChildren ? `<button class="drill" type="button" data-drill="${esc(w.id)}" aria-label="${esc(w.name)}の中を見る">›</button>` : ""}</td>
    </tr>`;
  }
  const p = r as PersonStat & Partial<TeamStat>;
  const out = listKind === "team" ? p.perPerson ?? 0 : p.output;
  return `<tr class="${on ? "on" : ""}" data-pick="${esc(p.id)}" aria-selected="${on}">
    ${pick}
    <td class="name"><b>${esc(p.name)}</b>${p.sub ? `<small>${esc(p.sub)}</small>` : ""}</td>
    <td class="num"><span class="track" style="width:60px"><span class="fill ${p.util > 1.05 ? "over" : ""}" style="width:${clamp(p.util / 1.4, 0, 1) * 100}%"></span><span class="tick" style="left:${100 / 1.4}%"></span></span> ${p.cap ? pct(p.util * 100) : "—"}</td>
    <td class="num ${p.over > 20 * 60 ? "neg" : ""}">${hours(p.over)}</td>
    <td class="num">${mh(out)}</td>
    <td class="num">${p.speed ? Math.round(p.speed) : "—"}</td>
    <td class="num">${Math.round(p.teach)}分</td>
  </tr>`;
}
function paintRows() {
  const scroll = document.getElementById("list-scroll");
  const body = document.getElementById("rows");
  if (!scroll || !body) return;
  const sel = new Set(S.sel[S.view] ?? []);
  const top = Math.max(0, scroll.scrollTop - 30);
  const start = Math.max(0, Math.floor(top / ROW_H) - 10);
  const end = Math.min(listRows.length, start + Math.ceil(scroll.clientHeight / ROW_H) + 20);
  const span = listKind === "work" ? 8 : 7;
  const spacer = (h: number) => (h > 0 ? `<tr class="spacer" aria-hidden="true"><td colspan="${span}" style="height:${h}px"></td></tr>` : "");
  body.innerHTML =
    spacer(start * ROW_H) + listRows.slice(start, end).map((r) => rowHtml(r, sel.has(r.id))).join("") + spacer((listRows.length - end) * ROW_H);
}

// ---------- 描く: 右（グラフ） ----------

const charts = new Map<string, echarts.ECharts>();
const tok = (n: string) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
function chart(id: string, option: echarts.EChartsCoreOption) {
  const el = document.getElementById(id);
  if (!el) return null;
  let c = charts.get(id);
  if (!c || c.getDom() !== el) {
    c?.dispose();
    c = echarts.init(el);
    charts.set(id, c);
  }
  c.setOption(option, true);
  return c;
}
function base() {
  const ink = tok("--ink"), muted = tok("--muted"), axis = tok("--axis"), grid = tok("--grid"), surface = tok("--surface"), line = tok("--line");
  return {
    ink, muted, axis, surface,
    text: { fontFamily: getComputedStyle(document.body).fontFamily, color: ink, fontSize: 11 },
    tip: { backgroundColor: surface, borderColor: line, borderWidth: 1, textStyle: { color: ink, fontSize: 12 }, extraCssText: "box-shadow:0 6px 18px rgba(0,0,0,.12);border-radius:8px;" },
    axisLine: { lineStyle: { color: axis } },
    split: { lineStyle: { color: grid, type: "solid", width: 1 } },
    label: { color: muted, fontSize: 11 },
    grid: { left: 6, right: 14, top: 10, bottom: 4, containLabel: true },
  };
}
const tipBody = (title: string, lines: string[]) => `<b>${esc(title)}</b><br>${lines.join("<br>")}`;
const lineKey = (color: string, dashed = false) =>
  `<span style="display:inline-block;width:12px;border-top:2px ${dashed ? "dashed" : "solid"} ${color};margin-right:6px;vertical-align:middle"></span>`;

function renderView() {
  const kind = viewKind(S.view);
  const rows = rowsFor(S.view);
  const sel = selected(S.view, rows);
  const keys = sel
    .map((r) => `<span class="key"><i style="background:var(${colorOf(r.id)})"></i><span title="${esc(r.name)}">${esc(r.name)}</span><button type="button" data-unpick="${esc(r.id)}" aria-label="${esc(r.name)}を外す">✕</button></span>`)
    .join("");
  const titles =
    kind === "work"
      ? [["予定との差", "pt"], ["予定と実際", "線 = 今日までの予定"], ["終わる見込み", "この4週のペース · 線 = 期日"], ["日程 × 工数", "一覧のすべて"]]
      : [["稼働率", "点線 = 割り当て済みの予定"], ["働いた時間", PERIOD_LABEL[S.period]], [kind === "team" ? "成果量（1人あたり）" : "成果量", "週"], ["業務スピード", "100 = 見積どおり"]];
  for (const c of charts.values()) c.dispose();
  charts.clear();
  const noHours =
    kind !== "work" && !ctx!.people.People.some((p) => ctx!.people.Periods[S.period].some((i) => (p.Worked[i] ?? 0) > 0));
  document.getElementById("view")!.innerHTML = `
    <div class="view-head">${keys || `<span class="muted">一覧で選ぶと比べられます（5つまで）</span>`}${noHours ? `<span class="muted">この期間の実績工数がありません（タイマーか実績の入力で出ます）</span>` : ""}</div>
    <div class="charts">${titles.map(([t, s], i) => `<div class="cell"><h3>${t}<small>${s}</small></h3><div class="chart" id="c${i}"></div></div>`).join("")}</div>`;
  setTimeout(() => (kind === "work" ? workCharts(rows as WorkRow[], sel as WorkRow[]) : peopleCharts(sel as PersonStat[])), 0);
}

function workCharts(rows: WorkRow[], sel: WorkRow[]) {
  const tree = ctx!.tree;
  const b = base();
  const h = HISTORY[S.period];
  const dates = Array.from({ length: h }, (_, i) => tree.today - (h - 1 - i) * 7);
  const cats = dates.map((d, i) => (i === h - 1 ? "今日" : monthDay(d)));
  // 1. 予定との差の推移
  chart("c0", {
    textStyle: b.text, grid: b.grid,
    tooltip: { ...b.tip, trigger: "axis", formatter: (ps: any) => `<b>${esc(ps[0].axisValue)}</b><br>${ps.map((p: any) => `${lineKey(p.color)}${esc(p.seriesName)} <b>${signed(p.value)}pt</b>`).join("<br>")}` },
    xAxis: { type: "category", data: cats, boundaryGap: false, axisLine: b.axisLine, axisTick: { show: false }, axisLabel: { ...b.label, interval: Math.ceil(cats.length / 6) - 1 } },
    yAxis: { type: "value", axisLabel: { ...b.label, formatter: (v: number) => signed(v) }, splitLine: b.split },
    series: sel.map((r, si) => ({
      name: r.name, type: "line", data: gapSeries(tree, r, dates).map((v) => Math.round(v * 10) / 10),
      lineStyle: { width: 2, color: tok(colorOf(r.id)) }, itemStyle: { color: tok(colorOf(r.id)), borderColor: b.surface, borderWidth: 2 },
      showSymbol: true, symbolSize: (_v: unknown, p: any) => (p.dataIndex === dates.length - 1 ? 8 : 0),
      ...(si === 0 ? { markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: b.axis, type: "solid", width: 1 }, data: [{ yAxis: 0 }] } } : {}),
    })),
  });
  // 2. 予定と実際
  const names = sel.map((r) => r.name);
  const yCat = { type: "category", data: names, inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: b.ink, fontSize: 11, width: 104, overflow: "truncate" } };
  chart("c1", {
    textStyle: b.text, grid: { ...b.grid, right: 40 },
    tooltip: { ...b.tip, trigger: "item", formatter: (q: any) => { const r = sel[q.dataIndex]; return tipBody(r.name, [`実際 <b>${pct(r.actual)}</b>`, `予定 ${pct(r.plan)}`, `差 <b>${signed(r.gap)}pt</b>`]); } },
    xAxis: { type: "value", max: 100, axisLine: b.axisLine, splitLine: b.split, axisLabel: { ...b.label, formatter: "{value}%" } },
    yAxis: yCat,
    series: [
      {
        type: "bar", barMaxWidth: 14, showBackground: true, backgroundStyle: { color: tok("--grid"), borderRadius: 4 },
        data: sel.map((r) => ({ value: Math.round(r.actual), itemStyle: { color: tok(colorOf(r.id)), borderRadius: [0, 4, 4, 0] } })),
        label: { show: true, position: "right", color: b.ink, fontSize: 11, formatter: (q: any) => `${q.value}%` },
      },
      { type: "scatter", symbol: "rect", symbolSize: [2, 22], data: sel.map((r, i) => [r.plan, i]), itemStyle: { color: b.ink }, z: 5, tooltip: { show: false } },
    ],
  });
  // 3. 終わる見込み（今日から、この4週のペースで100%になる日。線は期日）
  const DAYMS = 86400000;
  const finishOf = (r: WorkRow) => r.finish ?? tree.today;
  const ends = sel.flatMap((r) => [r.end, finishOf(r)]);
  chart("c2", {
    textStyle: b.text, grid: { ...b.grid, right: 56 },
    tooltip: { ...b.tip, trigger: "item", formatter: (q: any) => { const r = sel[q.value[0]]; return tipBody(r.name, [`期日 ${monthDay(r.end)}`, r.done ? "完了" : `見込み <b>${monthDay(finishOf(r))}</b>（${r.slip > 0 ? `期日より ${r.slip}週あと` : "間に合う"}）`]); } },
    xAxis: {
      type: "time", min: tree.today * DAYMS, max: (Math.max(...ends, tree.today + 28) + 14) * DAYMS,
      axisLine: b.axisLine, splitLine: b.split,
      axisLabel: { ...b.label, hideOverlap: true, showMinLabel: true, showMaxLabel: false, formatter: (v: number) => (Math.round(v / DAYMS) === tree.today ? "今日" : monthDay(Math.round(v / DAYMS))) },
    },
    yAxis: yCat,
    series: [
      {
        type: "custom", encode: { x: [1, 2], y: 0 },
        data: sel.map((r, i) => ({ value: [i, tree.today * DAYMS, finishOf(r) * DAYMS], itemStyle: { color: tok(colorOf(r.id)) } })),
        renderItem: (_params: any, api: any) => {
          const y = api.value(0), s = api.coord([api.value(1), y]), e = api.coord([api.value(2), y]);
          const r = sel[y];
          const text = r.done ? "完了" : r.slip >= 40 ? "未定" : r.slip > 0 ? `+${r.slip}週` : "間に合う";
          return {
            type: "group",
            children: [
              { type: "rect", shape: { x: s[0], y: s[1] - 6, width: Math.max(2, e[0] - s[0]), height: 12, r: [0, 4, 4, 0] }, style: { fill: api.visual("color") } },
              { type: "text", style: { text, x: Math.max(s[0], e[0]) + 6, y: s[1], verticalAlign: "middle", fill: b.ink, font: "11px sans-serif" } },
            ],
          };
        },
      },
      { type: "scatter", symbol: "rect", symbolSize: [2, 22], data: sel.map((r, i) => [r.end * DAYMS, i]), itemStyle: { color: b.ink }, z: 5, tooltip: { show: false } },
    ],
  });
  // 4. 日程 × 工数（一覧のすべて。選んだものだけ色と名前）
  const maxEst = Math.max(1, ...rows.map((r) => r.est));
  const selIds = new Set(sel.map((r) => r.id));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const points = [...rows].sort((a, c) => Number(selIds.has(a.id)) - Number(selIds.has(c.id)));
  const c3 = chart("c3", {
    textStyle: b.text, grid: { left: 6, right: 16, top: 22, bottom: 22, containLabel: true },
    tooltip: { ...b.tip, trigger: "item", formatter: (q: any) => { const r = byId.get(q.data.id)!; return tipBody(r.name, [`予定との差 <b>${signed(r.gap)}pt</b>`, `工数効率 <b>${r.ac > 0 ? r.eff.toFixed(2) : "—"}</b>`, `見積 ${mh(r.est)} · 実績 ${mh(r.ac)}`]); } },
    xAxis: { type: "value", min: -40, max: 30, name: "予定との差", nameLocation: "middle", nameGap: 22, nameTextStyle: { color: b.muted, fontSize: 10 }, axisLine: b.axisLine, splitLine: b.split, axisLabel: b.label },
    yAxis: { type: "value", min: 0.4, max: 1.6, interval: 0.2, name: "工数効率", nameTextStyle: { color: b.muted, fontSize: 10 }, axisLine: b.axisLine, splitLine: b.split, axisLabel: { ...b.label, formatter: (v: number) => v.toFixed(1) } },
    series: [{
      type: "scatter",
      large: points.length > 2000,
      data: points.map((r) => ({
        id: r.id, value: [clamp(r.gap, -40, 30), clamp(r.eff, 0.4, 1.6), r.est],
        itemStyle: selIds.has(r.id) ? { color: tok(colorOf(r.id)), borderColor: b.surface, borderWidth: 2 } : { color: tok("--plan"), opacity: 0.5 },
        label: { show: selIds.has(r.id) },
      })),
      symbolSize: (v: number[]) => 6 + Math.sqrt(v[2] / maxEst) * 26,
      label: { position: "right", color: b.ink, fontSize: 11, formatter: (q: any) => byId.get(q.data.id)?.name ?? "" },
      labelLayout: { hideOverlap: true },
      markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: b.axis, type: "solid", width: 1 }, data: [{ xAxis: 0 }, { yAxis: 1 }] },
      markArea: { silent: true, itemStyle: { color: tok("--bad-soft") }, label: { show: true, position: "insideBottomLeft", color: b.muted, fontSize: 10, formatter: "遅れ・工数超過" }, data: [[{ coord: [-40, 0.4] }, { coord: [0, 1] }]] },
    }],
  });
  c3?.on("click", (q: any) => q.data?.id && toggle(S.view, q.data.id));
}

function peopleCharts(sel: PersonStat[]) {
  const data = ctx!.people;
  const b = base();
  const h = HISTORY[S.period];
  const now = data.Now;
  const past = Array.from({ length: h }, (_, i) => now - h + 1 + i).filter((i) => i >= 0);
  const all = [...past, ...Array.from({ length: data.Weeks.length - 1 - now }, (_, i) => now + 1 + i)];
  const label = (i: number) => (i === now ? "今週" : monthDay(dayNumber(data.Weeks[i])));
  const lineTip = (unit: (v: number) => string) => ({
    ...b.tip, trigger: "axis",
    formatter: (ps: any) => `<b>${esc(ps[0].axisValue)}</b><br>${ps.filter((p: any) => p.value != null).map((p: any) => `${lineKey(p.color, p.seriesName.endsWith(" 予定"))}${esc(p.seriesName.replace(/ 予定$/, ""))} <b>${unit(p.value)}</b>`).join("<br>")}`,
  });
  // 1. 稼働率（過去は実線、今週から先は割り当て済みの予定で点線）
  const util: any[] = [];
  sel.forEach((r, si) => {
    const color = tok(colorOf(r.id));
    const at = (i: number) => { const v = r.weekLoad(i); return v === null ? null : Math.round(v * 100); };
    util.push({
      name: r.name, type: "line", data: all.map((i) => (i < now ? at(i) : null)), lineStyle: { width: 2, color }, itemStyle: { color }, symbol: "none",
      ...(si === 0 ? { markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: b.ink, opacity: 0.35, type: "solid", width: 1 }, data: [{ yAxis: 100 }] } } : {}),
    });
    util.push({ name: r.name + " 予定", type: "line", data: all.map((i) => (i >= now - 1 ? at(i) : null)), lineStyle: { width: 2, color, type: "dashed" }, itemStyle: { color }, symbol: "none" });
  });
  chart("c0", {
    textStyle: b.text, grid: b.grid, tooltip: lineTip((v) => `${v}%`),
    xAxis: { type: "category", data: all.map(label), boundaryGap: false, axisLine: b.axisLine, axisTick: { show: false }, axisLabel: { ...b.label, interval: Math.ceil(all.length / 6) - 1 } },
    yAxis: { type: "value", min: 0, axisLabel: { ...b.label, formatter: "{value}%" }, splitLine: b.split },
    series: util,
  });
  // 2. 働いた時間（期間）: 稼働できる時間の内と、超えた分
  const names = sel.map((r) => r.name);
  const yCat = { type: "category", data: names, inverse: true, axisLine: { show: false }, axisTick: { show: false }, axisLabel: { color: b.ink, fontSize: 11, width: 90, overflow: "truncate" } };
  chart("c1", {
    textStyle: b.text, grid: { ...b.grid, top: 26, right: 20 },
    tooltip: { ...b.tip, trigger: "axis", axisPointer: { type: "shadow" }, formatter: (ps: any) => { const r = sel[ps[0].dataIndex]; return tipBody(r.name, [`働いた時間 <b>${hours(r.worked)}</b>`, `稼働できる時間 ${hours(r.cap)}`, `超えた分 <b>${hours(r.over)}</b>`]); } },
    legend: { top: 0, right: 0, itemWidth: 10, itemHeight: 10, textStyle: { color: b.muted, fontSize: 11 }, data: ["稼働できる時間の内", "超えた分"] },
    xAxis: { type: "value", axisLine: b.axisLine, splitLine: b.split, axisLabel: { ...b.label, formatter: "{value}h" } },
    yAxis: yCat,
    series: [
      { name: "稼働できる時間の内", type: "bar", stack: "h", barMaxWidth: 14, data: sel.map((r) => Math.round((r.worked - r.over) / 6) / 10), itemStyle: { color: tok("--meas") } },
      { name: "超えた分", type: "bar", stack: "h", barMaxWidth: 14, data: sel.map((r) => ({ value: Math.round(r.over / 6) / 10, itemStyle: { borderRadius: [0, 4, 4, 0] } })), itemStyle: { color: tok("--over") } },
      { type: "scatter", symbol: "rect", symbolSize: [2, 22], data: sel.map((r, i) => [Math.round(r.cap / 6) / 10, i]), itemStyle: { color: b.ink }, z: 5, tooltip: { show: false } },
    ],
  });
  // 3. 成果量の推移（完了した週に数える。今週は途中なので出さない）
  const done = past.filter((i) => i < now);
  chart("c2", {
    textStyle: b.text, grid: b.grid, tooltip: lineTip((v) => `${v}MH`),
    xAxis: { type: "category", data: done.map(label), boundaryGap: false, axisLine: b.axisLine, axisTick: { show: false }, axisLabel: { ...b.label, interval: Math.ceil(done.length / 6) - 1 } },
    yAxis: { type: "value", axisLabel: { ...b.label, formatter: "{value}MH" }, splitLine: b.split },
    series: sel.map((r) => ({ name: r.name, type: "line", data: done.map((i) => Math.round(r.weekOutput(i) / 6) / 10), lineStyle: { width: 2, color: tok(colorOf(r.id)) }, itemStyle: { color: tok(colorOf(r.id)) }, symbol: "none" })),
  });
  // 4. 業務スピード
  chart("c3", {
    textStyle: b.text, grid: { ...b.grid, right: 34 },
    tooltip: { ...b.tip, trigger: "item", formatter: (q: any) => tipBody(sel[q.dataIndex].name, [`業務スピード <b>${q.value}</b>`]) },
    xAxis: { type: "value", min: 0, axisLine: b.axisLine, splitLine: b.split, axisLabel: b.label },
    yAxis: yCat,
    series: [{
      type: "bar", barMaxWidth: 14,
      data: sel.map((r) => ({ value: Math.round(r.speed), itemStyle: { color: tok(colorOf(r.id)), borderRadius: [0, 4, 4, 0] } })),
      label: { show: true, position: "right", color: b.ink, fontSize: 11 },
      markLine: { silent: true, symbol: "none", label: { show: false }, lineStyle: { color: b.ink, opacity: 0.35, type: "solid", width: 1 }, data: [{ xAxis: 100 }] },
    }],
  });
}

// ---------- 全体 ----------

function render() {
  if (!ctx) return;
  renderNav();
  renderList();
  renderView();
}
function route() {
  if (!ctx) return;
  const h = location.hash.replace("#", "");
  const views = ["all", ...depthViews(ctx.tree), "leaf", "teams", "people"];
  S.view = views.includes(h) ? h : "d1";
  render();
}

root.addEventListener("click", (e) => {
  const t = (e.target as HTMLElement).closest<HTMLElement>("[data-sort],[data-drill],[data-unpick],[data-unparent],[data-pick],[data-logout],[data-reload]");
  if (!t || !ctx) return;
  if ("logout" in t.dataset) {
    gate();
    return;
  }
  if ("reload" in t.dataset) {
    void load(ctx.user);
    return;
  }
  if (t.dataset.sort) {
    const [kind, k] = t.dataset.sort.split(":") as [Kind, string];
    const cur = S.sort[kind];
    S.sort[kind] = { k, dir: cur.k === k ? -cur.dir : k === "name" || k === "gap" || k === "end" ? 1 : -1 };
    renderList();
    return;
  }
  if (t.dataset.drill) {
    // 中を見る: 1つ下の段へ、この行の下だけに絞って移る
    const id = t.dataset.drill;
    const depth = id === "all" ? 0 : ctx.tree.nodes.get(id)!.depth;
    const views = depthViews(ctx.tree);
    const next = depth + 1 <= views.length ? `d${depth + 1}` : "leaf";
    if (id === "all") delete S.parent[next];
    else S.parent[next] = id;
    delete S.sel[next];
    e.stopPropagation();
    location.hash = next;
    return;
  }
  if (t.dataset.unpick) {
    toggle(S.view, t.dataset.unpick);
    return;
  }
  if ("unparent" in t.dataset) {
    delete S.parent[S.view];
    delete S.sel[S.view];
    render();
    return;
  }
  if (t.dataset.pick) toggle(S.view, t.dataset.pick);
});
root.addEventListener("change", (e) => {
  const el = e.target as HTMLInputElement | HTMLSelectElement;
  if (el.id === "only-issues") S.onlyIssues = (el as HTMLInputElement).checked;
  else if (el.id === "show-done") S.showDone = (el as HTMLInputElement).checked;
  else if (el.id === "f-period") S.period = el.value as PeriodKey;
  else if (el.id === "f-range") {
    S.range = el.value as "all" | "mine";
    S.sel = {};
    S.color = {};
    S.parent = {};
  } else return;
  render();
});
window.addEventListener("hashchange", route);
new ResizeObserver(() => { for (const c of charts.values()) c.resize(); }).observe(root);
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => ctx && renderView());

// ---------- 入口（誰が見るか） ----------

let users: User[] = [];
let database: { name: string; primary: boolean; primary_name: string } | null = null;
let firstLoad = true;
let lastUserId = "";

async function load(user: User) {
  root.innerHTML = `<div class="loading">読み込み中…</div>`;
  try {
    const [work, people] = await Promise.all([api.boardWork(user.Id), api.boardPeople(user.Id)]);
    const tree = buildWorkTree(work);
    memo.clear();
    const shown = new Set(people.People.map((p) => p.Id));
    ctx = { user, work, people, tree, mine: touchedBy(tree, shown), loadedAt: new Date() };
    // 社長は全社、それ以外は自分の部屋の人の仕事から始める。開き直したら選び直す。
    if (firstLoad || user.Id !== lastUserId) {
      S.range = people.ViewerRole === "president" || shown.size <= 1 ? "all" : "mine";
      S.sel = {};
      S.color = {};
      S.parent = {};
      firstLoad = false;
      lastUserId = user.Id;
    }
    renderShell();
    route();
  } catch (error) {
    root.innerHTML = `<div class="loading">読み込めませんでした: ${esc(error instanceof Error ? error.message : String(error))}</div>`;
  }
}

function gate(message = "") {
  ctx = null;
  for (const c of charts.values()) c.dispose();
  charts.clear();
  const remembered = store.get(USER_KEY);
  root.innerHTML = `<div class="gate"><form id="gate">
      <h1><b>QOLONY</b>管理ボード</h1>
      <label>見る人<select id="gate-user">${users.map((u) => `<option value="${esc(u.Id)}" ${u.Id === remembered ? "selected" : ""}>${esc(u.Name)}</option>`).join("")}</select></label>
      <label id="gate-pass-row">パスワード<input id="gate-pass" type="password" autocomplete="current-password"></label>
      ${message ? `<p class="error">${esc(message)}</p>` : ""}
      <button type="submit">開く</button>
    </form></div>`;
  const select = document.getElementById("gate-user") as HTMLSelectElement;
  const row = document.getElementById("gate-pass-row")!;
  const sync = () => {
    row.hidden = !users.find((u) => u.Id === select.value)?.HasPassword;
  };
  select.addEventListener("change", sync);
  sync();
  document.getElementById("gate")!.addEventListener("submit", async (e) => {
    e.preventDefault();
    const user = users.find((u) => u.Id === select.value);
    if (!user) return;
    if (user.HasPassword) {
      const password = (document.getElementById("gate-pass") as HTMLInputElement).value;
      try {
        const result = await api.verifyPassword(user.Id, password);
        if (!result.ok) return gate("パスワードが違います");
      } catch (error) {
        return gate(error instanceof Error ? error.message : "パスワードを確かめられませんでした");
      }
    }
    store.set(USER_KEY, user.Id);
    void load(user);
  });
}

async function start() {
  root.innerHTML = `<div class="loading">読み込み中…</div>`;
  try {
    const meta = await api.meta();
    users = meta.users.filter((u) => u.IsActive);
    database = meta.database ?? null;
  } catch (error) {
    root.innerHTML = `<div class="loading">サーバーにつながりません: ${esc(error instanceof Error ? error.message : String(error))}</div>`;
    return;
  }
  // パスワードの無い人は、前に選んだ人でそのまま開く
  const remembered = users.find((u) => u.Id === store.get(USER_KEY));
  if (remembered && !remembered.HasPassword) void load(remembered);
  else gate();
}

void start();
