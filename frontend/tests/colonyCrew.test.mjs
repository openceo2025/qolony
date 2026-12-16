import test from "node:test";
import assert from "node:assert/strict";
import {
  ANT_REFUSAL,
  ROSTER_CELL,
  antMoveText,
  canMoveAnt,
  crewIndex,
  homeOf,
  nestRoster,
  pieceMovable,
  piecesToRelease,
  piecesToTake,
  piecesToTakeOrOver,
  pieceTakeable,
  planAntMove,
  takeoverQuestion,
  TAKEOVER_REFUSAL,
  rosterAnts,
  sweetPieces,
} from "../src/colony/crewRules.ts";

// 采配（アリを運ぶ・外す）の決まり。サーバー側は backend/tests/domain/test_colony_crew.py が同じ形を確かめる。

const piece = (id, assignee, fields = {}) => ({ id, assignee, status: "NotStart", actual: 0, timing: false, ...fields });
const ids = (pieces) => pieces.map((p) => p.id);
const everyone = new Set(["boss", "chief", "a", "b", "c"]);

test("動かせるかけらは、未着手で実績もタイマーも無いものだけ", () => {
  assert.equal(pieceMovable(piece("1", "a")), true);
  assert.equal(pieceMovable(piece("1", "a", { status: "DuringStart" })), false);
  assert.equal(pieceMovable(piece("1", "a", { actual: 15 })), false);
  assert.equal(pieceMovable(piece("1", "a", { timing: true })), false);
  assert.equal(pieceMovable(piece("1", "a", { status: "Completion" })), false);
});

test("係長以上は誰のアリでも、一般は自分のアリだけ動かせる", () => {
  assert.equal(canMoveAnt(true, "chief", "a"), true);
  assert.equal(canMoveAnt(false, "a", "a"), true);
  assert.equal(canMoveAnt(false, "a", "b"), false);
  assert.match(ANT_REFUSAL, /係長以上/);
});

test("外した仕事は、置いた人 → エリアの担当 → 操作した人のうち、本人でない在籍者へ戻る", () => {
  assert.equal(homeOf("a", ["boss", "chief", "c"], everyone), "boss");
  assert.equal(homeOf("a", ["a", "chief", "c"], everyone), "chief");
  assert.equal(homeOf("a", ["gone", "a", "c"], everyone), "c");
  assert.equal(homeOf("a", [null, undefined, "a"], everyone), null);
});

test("割っていないお菓子は、その1つを渡す（前の担当から替わる）", () => {
  const result = piecesToTake([piece("1", "b")], "a", "boss", everyone);
  assert.deepEqual(ids(result.pieces), ["1"]);
  assert.equal(result.reason, null);
});

test("残り1つが着手済み・実績あり・計測中なら渡さない", () => {
  for (const fields of [{ status: "DuringStart" }, { actual: 30 }, { timing: true }]) {
    const pieces = [piece("1", "b", { status: "Completion" }), piece("2", "b", fields)];
    assert.equal(piecesToTake(pieces, "a", "boss", everyone).reason, "locked");
  }
});

test("食べ終わったお菓子と、もう本人のお菓子には落とせない", () => {
  assert.equal(piecesToTake([piece("1", "b", { status: "Completion" })], "a", "boss", everyone).reason, "finished");
  assert.equal(piecesToTake([piece("1", "b", { status: "Abort" })], "a", "boss", everyone).reason, "finished");
  assert.equal(piecesToTake([piece("1", "a"), piece("2", "a")], "a", "boss", everyone).reason, "already");
});

test("割ったお菓子は、まだ誰にも渡していないかけら（置いた人や外した人が持つもの）を全部渡す", () => {
  const pieces = [
    piece("1", "boss"),
    piece("2", "b"),
    piece("3", "gone"),
    piece("4", "boss", { status: "DuringStart" }),
    piece("5", "boss", { status: "Completion" }),
  ];
  assert.deepEqual(ids(piecesToTake(pieces, "a", "boss", everyone).pieces), ["1", "3"]);
});

test("全部渡し済みなら、いちばん多く持つ人から1つ（その人の最後のかけら）を分けてもらう", () => {
  const pieces = [piece("1", "b"), piece("2", "b"), piece("3", "c"), piece("4", "c"), piece("5", "c")];
  assert.deepEqual(ids(piecesToTake(pieces, "a", "boss", everyone).pieces), ["5"]);
  // 同じ数なら、WBS 順で後ろのかけらを持つ人から。
  const tie = [piece("1", "b"), piece("2", "c"), piece("3", "c"), piece("4", "b")];
  assert.deepEqual(ids(piecesToTake(tie, "a", "boss", everyone).pieces), ["4"]);
});

test("1人1つずつなら割るよう促し、動かせるかけらが無ければ断る", () => {
  assert.equal(piecesToTake([piece("1", "b"), piece("2", "c")], "a", "boss", everyone).reason, "full");
  const started = [piece("1", "b", { status: "DuringStart" }), piece("2", "c", { actual: 10 })];
  assert.equal(piecesToTake(started, "a", "boss", everyone).reason, "none");
});

test("外すときは未着手の分だけ外し、着手済みは本人に残す", () => {
  const pieces = [piece("1", "a"), piece("2", "a", { status: "DuringStart" }), piece("3", "b"), piece("4", "a", { status: "Completion" })];
  const result = piecesToRelease(pieces, "a");
  assert.deepEqual(ids(result.pieces), ["1"]);
  assert.equal(result.kept, 1);
  assert.equal(result.reason, null);
  assert.equal(piecesToRelease([piece("1", "b")], "a").reason, "nothing");
  assert.equal(piecesToRelease([piece("1", "a", { timing: true })], "a").reason, "locked");
});

// ---- お菓子のタスクで確かめる ----

const task = (Id, fields = {}) => ({
  Id,
  Name: Id,
  ParentTaskId: null,
  AssigneeUserId: "boss",
  CreatorUserId: "boss",
  Status: "NotStart",
  ActualManHour: 0,
  WbsSortOrder: null,
  EndDate: "2026-12-20",
  CreateDate: "2026-12-01",
  IQuavisSyncExcluded: false,
  ...fields,
});
const names = { boss: "山田", chief: "田中", a: "鈴木", b: "高橋", c: "中村" };
const context = (fields = {}) => ({
  actor: "chief",
  takeOver: true,
  active: everyone,
  timing: new Set(),
  nameOf: (id) => names[id] ?? id,
  sweetName: (id) => id,
  ...fields,
});
const world = (extra = []) =>
  crewIndex([
    task("area", { AssigneeUserId: "chief" }),
    task("cake", { ParentTaskId: "area", CreatorUserId: "c" }),
    task("p1", { ParentTaskId: "cake", WbsSortOrder: 1, AssigneeUserId: "c" }),
    task("p2", { ParentTaskId: "cake", WbsSortOrder: 2, AssigneeUserId: "a" }),
    task("p3", { ParentTaskId: "cake", WbsSortOrder: 3, AssigneeUserId: "a", Status: "DuringStart" }),
    task("sugar", { ParentTaskId: "area", AssigneeUserId: "b", CreatorUserId: "b" }),
    task("hidden", { ParentTaskId: "area", IQuavisSyncExcluded: true }),
    ...extra,
  ]);

test("かけらは WBS 順で、同期対象外のタスクは数えない", () => {
  const index = world();
  assert.deepEqual(ids(sweetPieces(index, "cake", new Set(["p2"]))), ["p1", "p2", "p3"]);
  assert.equal(sweetPieces(index, "cake", new Set(["p2"]))[1].timing, true);
  assert.equal(index.byId.has("hidden"), false);
  assert.equal(index.topOf("p1").Id, "area");
});

test("巣のまわりのアリをお菓子へ落とすと、まだ渡していないかけらを担当にする", () => {
  const index = world();
  const plan = planAntMove(index, context(), { member: "b", from: null, to: "cake" });
  // 置いた人（中村）が持つ p1 が「まだ渡していない」かけら。
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes, { p1: "b" });
  assert.deepEqual(plan.taken, [{ id: "p1", from: "c" }]);
  assert.equal(antMoveText(index, context(), { member: "b", from: null, to: "cake" }, plan), "「cake」のかけら1つを高橋の担当にしました");
});

test("割っていないお菓子の担当を替えると、誰から替わったかを出す", () => {
  const index = world();
  const move = { member: "a", from: null, to: "sugar" };
  const plan = planAntMove(index, context(), move);
  assert.deepEqual(plan.changes, { sugar: "a" });
  // 置いた人（高橋）が持っていたので「まだ渡していない」扱い。
  assert.equal(antMoveText(index, context(), move, plan), "「sugar」を鈴木の担当にしました");
  const other = crewIndex([task("area"), task("solo", { ParentTaskId: "area", AssigneeUserId: "b", CreatorUserId: "c" })]);
  const swap = { member: "a", from: null, to: "solo" };
  assert.equal(antMoveText(other, context(), swap, planAntMove(other, context(), swap)), "「solo」の担当を高橋から鈴木に替えました");
});

test("お菓子の外へ離すと、着手していない分を置いた人へ戻し、着手済みは残す", () => {
  const index = world();
  const move = { member: "a", from: "cake", to: null };
  const plan = planAntMove(index, context(), move);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes, { p2: "c" });
  assert.equal(plan.kept, 1);
  assert.equal(plan.home, "c");
  assert.equal(antMoveText(index, context(), move, plan), "鈴木を「cake」から外しました。仕事は中村に戻ります（着手中の1つは鈴木のまま）");
});

test("置いた人が本人なら、エリアの担当 → 操作した人へ戻し、みな本人なら断る", () => {
  const index = world();
  const toArea = planAntMove(index, context(), { member: "b", from: "sugar", to: null });
  assert.equal(toArea.home, "chief");
  const alone = crewIndex([
    task("area", { AssigneeUserId: "a" }),
    task("solo", { ParentTaskId: "area", AssigneeUserId: "a", CreatorUserId: "a" }),
  ]);
  const refused = planAntMove(alone, context({ actor: "a" }), { member: "a", from: "solo", to: null });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /戻す人がいません/);
});

test("別のお菓子へ移すときは、外すのと担当にするのが両方通るときだけ動かす", () => {
  const index = world();
  const move = { member: "a", from: "cake", to: "sugar" };
  const plan = planAntMove(index, context(), move);
  assert.deepEqual(plan.changes, { p2: "c", sugar: "a" });
  assert.equal(antMoveText(index, context(), move, plan), "鈴木を「cake」から「sugar」へ移しました。「cake」の仕事は中村に戻ります（着手中の1つは鈴木のまま）");
  assert.deepEqual(plan.worked, []);
  assert.equal(plan.question, null);
  // 落とした先が着手済みなら、外すのと合わせて「実績ごと付け替えますか？」を聞いてから動かす（2026-12-16）。
  const started = world([task("busy", { ParentTaskId: "area", AssigneeUserId: "b", Status: "DuringStart", ActualManHour: 45 })]);
  const asked = planAntMove(started, context(), { member: "a", from: "cake", to: "busy" });
  assert.equal(asked.ok, true);
  assert.deepEqual(asked.changes, { p2: "c", busy: "a" });
  assert.equal(asked.question, "「busy」には高橋の実績45分があります。実績ごと鈴木に付け替えますか？");
});

// ---- 実績ごと付け替える（2026-12-16 社長要望）----

test("着手・実績のあるかけらも、確かめたうえでなら付け替えられる（計測中・完了は除く）", () => {
  assert.equal(pieceTakeable(piece("1", "a", { status: "DuringStart", actual: 90 })), true);
  assert.equal(pieceTakeable(piece("1", "a", { actual: 15 })), true);
  assert.equal(pieceTakeable(piece("1", "a", { status: "DuringStart", timing: true })), false);
  assert.equal(pieceTakeable(piece("1", "a", { status: "Completion" })), false);
  const worked = piecesToTakeOrOver([piece("1", "b", { status: "DuringStart", actual: 90 })], "a", "boss", everyone);
  assert.deepEqual(ids(worked.pieces), ["1"]);
  // 未着手が渡せるなら、そちらを聞かずに渡す。
  const mixed = piecesToTakeOrOver([piece("1", "boss", { actual: 30 }), piece("2", "boss")], "a", "boss", everyone);
  assert.deepEqual(ids(mixed.pieces), ["2"]);
  assert.equal(piecesToTakeOrOver([piece("1", "b", { timing: true })], "a", "boss", everyone).reason, "locked");
});

test("実績のあるお菓子へアリを落とすと、送る前に誰の実績が何分あるかを聞く", () => {
  const index = crewIndex([
    task("area"),
    task("solo", { ParentTaskId: "area", AssigneeUserId: "b", CreatorUserId: "boss", Status: "DuringStart", ActualManHour: 90 }),
  ]);
  const move = { member: "a", from: null, to: "solo" };
  const plan = planAntMove(index, context(), move);
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.changes, { solo: "a" });
  assert.deepEqual(ids(plan.worked), ["solo"]);
  assert.equal(plan.question, "「solo」には高橋の実績90分があります。実績ごと鈴木に付け替えますか？");
  assert.equal(
    antMoveText(index, context(), move, { ...plan, tookOver: [{ id: "solo", minutes: 90 }] }),
    "「solo」の担当を高橋から鈴木に替えました（実績90分も鈴木へ移しました）",
  );
  // 一般（采配の権限なし）は、自分のアリでもほかの人の実績を引き取れない。
  const member = planAntMove(index, context({ actor: "a", takeOver: false }), move);
  assert.equal(member.ok, false);
  assert.equal(member.reason, TAKEOVER_REFUSAL);
});

test("聞く文は、人ごとに実績を足し、実績0の着手は「着手済みの仕事」と書く（サーバーと同じ文面）", () => {
  const nameOf = (id) => names[id] ?? id;
  const text = takeoverQuestion(
    "「設計」",
    "鈴木",
    [piece("1", "b", { actual: 30 }), piece("2", "b", { actual: 15 }), piece("3", "c", { status: "DuringStart" })],
    nameOf,
  );
  assert.equal(text, "「設計」には高橋の実績45分と中村の着手済みの仕事があります。実績ごと鈴木に付け替えますか？");
});

test("着手しているアリはつまめない理由を出し、もとのお菓子に戻したら何もしない", () => {
  const index = world([task("eating", { ParentTaskId: "area", AssigneeUserId: "a", Status: "DuringStart" })]);
  const refused = planAntMove(index, context(), { member: "a", from: "eating", to: null });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /着手しています/);
  assert.deepEqual(planAntMove(index, context(), { member: "a", from: "cake", to: "cake" }).changes, {});
  const timed = planAntMove(index, context({ timing: new Set(["sugar"]) }), { member: "a", from: null, to: "sugar" });
  assert.equal(timed.reason, "「sugar」は高橋がタイマーで計っています。計測中の仕事は付け替えません");
});

// ---- 巣のまわりの並び ----

const minGap = (points) => {
  let gap = Infinity;
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++) gap = Math.min(gap, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
  return gap;
};

test("30人までは巣の入口のまわり（エリアを置かない範囲）に、重ならず、穴の上を避けて並ぶ", () => {
  const spots = nestRoster(30);
  assert.equal(spots.length, 30);
  assert.ok(minGap(spots) >= ROSTER_CELL.w * 0.9, `gap ${minGap(spots)}`);
  for (const p of spots) {
    assert.ok(Math.abs(p.x) <= 230 && p.y >= -132 && p.y <= 168, JSON.stringify(p));
    assert.ok(Math.hypot((p.x - 2) / 132, (p.y - 34) / 54) >= 1, JSON.stringify(p));
  }
  // 少ない人数は巣の手前から並ぶ（いつも同じ場所）。
  assert.deepEqual(nestRoster(6), spots.slice(0, 6));
  assert.deepEqual(nestRoster(6), nestRoster(6));
});

test("人数が多いときは外へ広げても重ならない", () => {
  const spots = nestRoster(60);
  assert.equal(spots.length, 60);
  assert.ok(minGap(spots) >= ROSTER_CELL.w * 0.9);
  assert.equal(new Set(spots.map((p) => `${p.x},${p.y}`)).size, 60);
});

test("巣のまわりのアリの「いま」は、食べている・待っているお菓子の数", () => {
  const crew = [
    { owner: "a", food: "cake", mode: "eat" },
    { owner: "a", food: "sugar", mode: "wait" },
    { owner: "a", food: "cake", mode: "wait" },
    { owner: "b", food: "cake", mode: "carry" },
  ];
  const ants = rosterAnts(["a", "b"], crew);
  assert.deepEqual(
    ants.map((ant) => [ant.owner, ant.doing]),
    [
      ["a", "お菓子2つを担当"],
      ["b", "手すき（担当なし）"],
    ],
  );
  assert.deepEqual(ants[0].point, nestRoster(2)[0]);
});
