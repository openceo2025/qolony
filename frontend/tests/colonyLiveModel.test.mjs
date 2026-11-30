import test from "node:test";
import assert from "node:assert/strict";
import {
  buildProjectColony,
  carryPose,
  colonyCanEdit,
  draftFood,
  canSplitAt,
  chocolateSquares,
  planSplit,
  sweetSize,
  kindForHeight,
  packAroundNest,
  planSweets,
  squash,
  workdaysBetween,
  plannedProgressMap,
  paceParts,
  paceText,
} from "../src/colony/liveModel.ts";
import { makeFakeTasks } from "../src/colony/fakeTasks.ts";

let order = 0;
const task = (Id, ParentTaskId = null, fields = {}) => ({
  Id,
  Name: Id,
  ParentTaskId,
  Status: "NotStart",
  ProgressRate: 0,
  AssignedManHour: 60,
  ActualManHour: 0,
  EndDate: "2026-12-10",
  CreateDate: "2026-11-01",
  WbsSortOrder: order++,
  Signal: "Blue",
  AssigneeUserId: "u1",
  PlannedDeliverables: [],
  OutputDeliverables: [],
  IQuavisSyncExcluded: false,
  Memo: "",
  ...fields,
});
const user = { Id: "u1", Name: "テスト担当", IsActive: true, IsTopManager: false };

test("深さで種類が決まる: かけら・角砂糖1階層・包みキャンディー2階層・板チョコ3階層", () => {
  assert.deepEqual([0, 1, 2, 3, 5].map((h) => kindForHeight(h)), ["crumb", "sugar", "bonbon", "chocolate", "chocolate"]);
  // 巣の外で置いたお菓子は、置いたときの大きさより小さく見せない（まだ割っていない板チョコ）。
  assert.equal(kindForHeight(0, 3), "chocolate");
  assert.equal(kindForHeight(2, 1), "bonbon");
  const rows = [
    task("area"),
    task("crumb", "area"),
    task("cube", "area"),
    task("cube-1", "cube"),
    task("candy", "area"),
    task("candy-1", "candy"),
    task("candy-1-1", "candy-1"),
    task("bar", "area"),
    task("bar-1", "bar"),
    task("bar-1-1", "bar-1"),
    task("bar-1-1-1", "bar-1-1"),
    task("placed", "area", { ColonySize: 2 }),
  ];
  const { districts } = planSweets(rows);
  assert.deepEqual(
    districts.map((d) => [d.root.Id, d.sweets.map((s) => [s.root.Id, s.kind])]),
    [
      [
        "area",
        [
          ["crumb", "crumb"],
          ["cube", "sugar"],
          ["candy", "bonbon"],
          ["bar", "chocolate"],
          ["placed", "bonbon"],
        ],
      ],
    ],
  );
});

test("エリア（一番上のタスク）はお菓子にせず、深さ3を超える仕事はたどってお菓子にする", () => {
  const rows = [
    task("project"),
    task("phase", "project"),
    task("bar", "phase"),
    task("bar-1", "bar"),
    task("bar-1-1", "bar-1"),
    task("bar-1-1-1", "bar-1-1"),
    task("loose", "phase"),
    task("alone"),
  ];
  const { districts } = planSweets(rows);
  assert.equal(districts.length, 2);
  assert.equal(districts[0].root.Id, "project");
  assert.deepEqual(
    districts[0].sweets.map((s) => [s.root.Id, s.kind]),
    [
      ["bar", "chocolate"],
      ["loose", "crumb"],
    ],
  );
  // 子のない一番上のタスクは、そのまま1つのお菓子になる。
  assert.deepEqual(
    districts[1].sweets.map((s) => [s.root.Id, s.kind]),
    [["alone", "crumb"]],
  );
});

test("割れ方は数だけ大まかに合わせる。1階層は10まで、多い末端はまとめて描く", () => {
  const many = [task("area"), task("cube", "area"), ...Array.from({ length: 13 }, (_, i) => task("c" + i, "cube"))];
  const [sweet] = planSweets(many).districts[0].sweets;
  assert.equal(sweet.bits.groups.length, 10);
  assert.equal(sweet.bits.leaves, 13);
  assert.deepEqual(squash(["done", "done", "open", "active", "done", "done"], 3), ["done", "active", "done"]);
  assert.deepEqual(squash(["open", "done"], 4), ["open", "done"]);
});

test("完了は欠け、着手はアリが食べ、未着手だけの人は待ち、完了だけの人は運ぶ", () => {
  const rows = [
    task("area"),
    task("bar", "area"),
    task("a", "bar", { Status: "DuringStart", AssigneeUserId: "eater" }),
    task("b", "bar", { AssigneeUserId: "eater" }),
    task("c", "bar", { AssigneeUserId: "waiter" }),
    task("d", "bar", { Status: "Completion", AssigneeUserId: "carrier" }),
    task("e", "bar", { Status: "Abort", AssigneeUserId: "carrier" }),
    task("timed", "bar", { AssigneeUserId: "timer" }),
  ];
  const [sweet] = planSweets(rows, { TaskId: "timed" }).districts[0].sweets;
  assert.deepEqual(sweet.bits.groups.flat(), ["active", "open", "open", "done", "done", "active"]);
  assert.equal(sweet.bits.done, 2);
  assert.equal(sweet.bits.active, 2);
  assert.deepEqual(sweet.eaters, ["eater", "timer"]);
  assert.deepEqual(sweet.waiters, ["waiter"]);
  assert.deepEqual(sweet.carriers, ["carrier"]);
  const { world } = buildProjectColony(rows, [user], [], user.Id, { TaskId: "timed" }, false);
  assert.deepEqual(
    world.project.crew.map((a) => [a.owner, a.mode]).sort(),
    [
      ["carrier", "carry"],
      ["eater", "eat"],
      ["timer", "eat"],
      ["waiter", "wait"],
    ],
  );
});

test("地図にはお菓子だけを置く。食べ尽くしたお菓子と同期対象外は既定で描かない", () => {
  const rows = [
    task("root", null, { ProgressRate: 67 }),
    task("sweet", "root"),
    task("leaf", "sweet", { ActualManHour: 90 }),
    task("done", "sweet", { Status: "Completion" }),
    task("hidden", "sweet", { IQuavisSyncExcluded: true }),
    task("eaten", "root"),
    task("eaten-1", "eaten", { Status: "Completion" }),
  ];
  const { world, positions, foodOf } = buildProjectColony(rows, [user], [], user.Id, null, false);
  assert.deepEqual(
    world.foods.map((f) => f.id),
    ["sweet"],
  );
  const food = world.foods[0];
  assert.equal(food.kind, "sugar");
  assert.equal(food.detail.bookedMH, 1.5);
  assert.deepEqual(positions.get("leaf"), { x: food.x, y: food.y });
  assert.equal(foodOf.get("leaf"), "sweet");
  assert.equal(positions.has("hidden"), false);
  assert.ok(positions.has("eaten-1"), "食べ尽くしたお菓子のタスクも一覧から区画へ寄れる");
  assert.equal(world.delivered, 2);
  const all = buildProjectColony(rows, [user], [], user.Id, null, true);
  assert.deepEqual(
    all.world.foods.map((f) => f.id),
    ["sweet", "eaten"],
  );
});

test("並びはWBS順で、入力順に依存しない", () => {
  const rows = [task("z", null, { WbsSortOrder: 0 }), task("a", null, { WbsSortOrder: 1 })];
  const one = buildProjectColony(rows, [user], [], user.Id, null, false);
  const two = buildProjectColony([...rows].reverse(), [user], [], user.Id, null, false);
  assert.deepEqual(
    one.world.foods.map((f) => f.id),
    ["z", "a"],
  );
  assert.deepEqual(one.positions.get("a"), two.positions.get("a"));
});

test("区画は巣のまわりに重ならずに詰める", () => {
  const boxes = packAroundNest(Array.from({ length: 30 }, (_, i) => ({ w: 300 + (i % 4) * 90, h: 260 + (i % 3) * 80 })));
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i],
        b = boxes[j];
      const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
      assert.ok(apart, `${i} と ${j} が重なっている`);
    }
});

test("会社規模（架空1.1万件）でも一望できる広さに収まり、アリは担当者×お菓子で頭打ち", () => {
  const tasks = makeFakeTasks(11_000, 7, 0.72);
  const started = performance.now();
  const { world } = buildProjectColony(tasks, [user], [], user.Id, null, false);
  const elapsed = performance.now() - started;
  const { x, y } = world.project.extent;
  assert.ok(x / y > 0.6 && x / y < 2.4, `extent ${x} x ${y}`);
  assert.ok(world.foods.length < 1000);
  assert.ok(world.project.crew.length <= world.foods.length * 7);
  assert.ok(elapsed < 2000, "build " + elapsed + "ms");
});

test("運び手は巣とお菓子を往復し、帰りだけかけらを持つ", () => {
  const ant = { id: "a", owner: "u1", food: "f", mode: "carry", point: { x: 300, y: 0 }, face: -1, offset: 0 };
  const home = { x: 0, y: 0 };
  assert.deepEqual(carryPose(ant, home, 0).p, home);
  assert.equal(carryPose(ant, home, 0).load, false);
  // 往路 300/55 ≒ 5.45秒。到着後かじって、復路でかけらを持つ。
  assert.deepEqual(carryPose(ant, home, 5.6).p, ant.point);
  const back = carryPose(ant, home, 8);
  assert.equal(back.mode, "carry");
  assert.equal(back.load, true);
  assert.ok(back.p.x > 0 && back.p.x < 300);
});

// ---- 置き場所（2026-11-28）----
const frame = (X, Y, W, H) => ({ X, Y, W, H });
const spot = (X, Y) => ({ X, Y, W: null, H: null });
const overlapping = (a, b) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

test("置いたエリアと置いたお菓子は、保存した場所にそのまま出る。ほかのお菓子は空いた升に並ぶ", () => {
  const rows = [task("A"), task("s1", "A"), task("s2", "A"), task("s3", "A")];
  const placements = { A: frame(1000, 0, 600, 450), s1: spot(1160, 160) };
  const { world, areas } = buildProjectColony(rows, [user], [], user.Id, null, false, placements);
  const area = areas.find((a) => a.id === "A");
  assert.deepEqual(area.box, { x: 1000, y: 0, w: 600, h: 450 });
  assert.equal(area.placed, true);
  const at = (id) => world.foods.find((f) => f.id === id);
  assert.deepEqual([at("s1").x, at("s1").y], [1160, 160]);
  for (const id of ["s2", "s3"]) {
    const f = at(id);
    assert.ok(f.x > 1000 && f.x < 1600 && f.y > 0 && f.y < 450, `${id} は枠の中`);
    assert.ok(Math.hypot(f.x - 1160, f.y - 160) > 100, `${id} は置いたお菓子の升を避ける`);
  }
});

test("自動で並ぶエリアは、利用者が置いたエリアと巣の入口に重ならない", () => {
  const rows = [task("B"), task("b1", "B"), task("C"), task("c1", "C"), task("A"), task("a1", "A")];
  const placements = { A: frame(-150, -500, 400, 300) };
  const { areas } = buildProjectColony(rows, [user], [], user.Id, null, false, placements);
  const placed = areas.find((a) => a.id === "A").box;
  const nestZone = { x: -230, y: -132, w: 460, h: 300 };
  for (const id of ["B", "C"]) {
    const box = areas.find((a) => a.id === id).box;
    assert.equal(overlapping(box, placed), false, `${id} と置いたエリア`);
    assert.equal(overlapping(box, nestZone), false, `${id} と巣の入口`);
  }
});

test("枠を置いたエリアは、お菓子が無くても空のエリアとして残る（それ自体をお菓子にしない）", () => {
  const rows = [task("E")];
  const framed = buildProjectColony(rows, [user], [], user.Id, null, false, { E: frame(800, 0, 300, 300) });
  assert.deepEqual(framed.areas.map((a) => [a.id, a.sweets.length]), [["E", 0]]);
  assert.equal(framed.world.foods.length, 0);
  // 枠の無い一番上の末端タスクは、今までどおりそれ自体を1つのお菓子にする。
  const legacy = buildProjectColony(rows, [user], [], user.Id, null, false, {});
  assert.deepEqual(legacy.world.foods.map((f) => f.id), ["E"]);
});

test("縮められる限界は、まだ食べ終えていないお菓子だけで決まる", () => {
  const rows = [task("A"), task("open", "A"), task("done", "A", { Status: "Completion" })];
  const placements = { A: frame(0, 400, 900, 400), open: spot(150, 550), done: spot(800, 700) };
  const { areas } = buildProjectColony(rows, [user], [], user.Id, null, true, placements);
  const area = areas.find((a) => a.id === "A");
  assert.ok(area.contents.x <= 150 && area.contents.x + area.contents.w >= 150);
  assert.ok(area.contents.x + area.contents.w < 800, "完了したお菓子は限界にしない");
  // 完了を隠していても、置き場所のあるお菓子はエリアと一緒に動かせるよう持っておく。
  const hidden = buildProjectColony(rows, [user], [], user.Id, null, false, placements);
  assert.deepEqual(
    hidden.areas.find((a) => a.id === "A").sweets.map((s) => [s.id, s.done]).sort(),
    [["done", true], ["open", false]],
  );
});

test("落としたばかりのお菓子は、大きさのとおりの姿で落とした場所に描く", () => {
  const chocolate = draftFood("d1", 3, { x: 5, y: 6 }, "");
  assert.equal(chocolate.kind, "chocolate");
  assert.deepEqual([chocolate.x, chocolate.y, chocolate.draft], [5, 6, true]);
  assert.equal(draftFood("d2", 0, { x: 0, y: 0 }, "").kind, "crumb");
});

test("編集は有効な担当者とTop Managerに限る", () => {
  const assigned = task("assigned");
  assert.equal(colonyCanEdit(assigned, user), true);
  assert.equal(colonyCanEdit(assigned, { ...user, Id: "other" }), false);
  assert.equal(colonyCanEdit(assigned, { ...user, Id: "other", IsTopManager: true }), true);
  assert.equal(colonyCanEdit(assigned, { ...user, IsActive: false, IsTopManager: true }), false);
  assert.equal(colonyCanEdit(assigned, undefined), false);
});

// ---- 割る前は大きく、割って運ぶほど欠ける（2026-11-28）----
test("お菓子の大きさは種類ごとにいつも同じ。割る前から大きく、板チョコがいちばん大きい", () => {
  const sizes = ["crumb", "sugar", "bonbon", "chocolate"].map((kind) => sweetSize({ kind }));
  assert.deepEqual([...sizes].sort((a, b) => a - b), sizes);
  const rows = [task("A"), task("choco", "A", { ColonySize: 3 })];
  const { world } = buildProjectColony(rows, [user], [], user.Id, null, false);
  assert.equal(world.foods[0].kind, "chocolate");
  assert.equal(world.foods[0].size, sweetSize({ kind: "chocolate" }));
});

test("割る前の板チョコは 4×3 の1枚。割るとかけらごとに升を分け、12 を超えたら升を細かくする", () => {
  const whole = chocolateSquares([["open"]]);
  assert.deepEqual([whole.cols, whole.rows, new Set(whole.owner).size], [4, 3, 1]);
  const three = chocolateSquares([["open"], ["done"], ["active"]]);
  assert.equal(three.owner.length, 12);
  assert.deepEqual([0, 1, 2].map((i) => three.owner.filter((o) => o === i).length), [4, 4, 4]);
  assert.deepEqual(three.cells.map((c) => c.state), ["open", "done", "active"]);
  const many = chocolateSquares([Array(9).fill("open"), Array(9).fill("open")]);
  assert.ok(many.cols * many.rows >= 18 && new Set(many.owner).size === 18);
});

test("割る: 初めは2つに割って見積を等分し、実績は最初のかけらへ。次からは既存を残して1つ足す", () => {
  const parent = task("P", "A", { AssignedManHour: 241, ActualManHour: 30, Revision: "r0" });
  const first = planSplit(parent, []);
  assert.deepEqual(first.map((c) => [c.Name, c.AssignedManHour, c.ActualManHour]), [["かけら1", 121, 30], ["かけら2", 120, 0]]);
  assert.ok(first.every((c) => c.EndDate === parent.EndDate && c.AssigneeUserId === "u1"));
  const kids = [task("k1", "P", { AssignedManHour: 120, Revision: "r1" }), task("k2", "P", { AssignedManHour: 90, Revision: "r2" })];
  const more = planSplit(parent, kids);
  assert.deepEqual(more.map((c) => c.ExistingTaskId ?? c.Name), ["k1", "k2", "かけら3"]);
  assert.deepEqual(more.map((c) => c.ExpectedRevision ?? null), ["r1", "r2", null]);
  assert.equal(more[2].AssignedManHour, 90);
});

test("割れる深さは種類で決まる。かけらは割らない", () => {
  assert.deepEqual([0, 1, 2, 3].map((d) => canSplitAt("chocolate", d)), [true, true, true, false]);
  assert.deepEqual([0, 1].map((d) => canSplitAt("bonbon", d)), [true, true]);
  assert.equal(canSplitAt("bonbon", 2), false);
  assert.deepEqual([canSplitAt("sugar", 0), canSplitAt("sugar", 1), canSplitAt("crumb", 0)], [true, false, false]);
});

// ---- 予定の進み具合（巣の外の円グラフ） ----

test("workdays skip weekends and weekday holidays only", () => {
  // 2026-11-30 は月曜。12/4 金曜まで5日、12/7 月曜を足して6日。
  assert.equal(workdaysBetween("2026-11-30", "2026-12-04"), 5);
  assert.equal(workdaysBetween("2026-11-30", "2026-12-07"), 6);
  assert.equal(workdaysBetween("2026-12-05", "2026-12-06"), 0);
  // 平日の休日は引き、土日に重なる休日は二重に引かない。
  assert.equal(workdaysBetween("2026-11-30", "2026-12-04", ["2026-12-02", "2026-12-05"]), 4);
  assert.equal(workdaysBetween("2026-12-04", "2026-11-30"), 0);
});

test("planned progress counts today as finished and follows the schedule", () => {
  const leaf = task("a", null, { StartDate: "2026-11-30", EndDate: "2026-12-04" });
  const at = (today, holidays = []) => plannedProgressMap([leaf], { today, holidays }).get("a");
  assert.equal(at("2026-11-27"), 0);
  assert.equal(at("2026-11-30"), 20);
  assert.equal(at("2026-12-02"), 60);
  assert.equal(at("2026-12-04"), 100);
  assert.equal(at("2026-12-20"), 100);
  // 休日があれば分母が減り、1日あたりの予定が増える。
  assert.equal(at("2026-11-30", ["2026-12-03"]), 25);
});

test("parent planned progress is weighted by estimates like the real progress and skips aborted work", () => {
  const tasks = [
    task("root", null, { StartDate: "2026-11-30", EndDate: "2026-12-11" }),
    // 終わっているはずの仕事（見積 60）
    task("early", "root", { StartDate: "2026-11-23", EndDate: "2026-11-27", AssignedManHour: 60 }),
    // まだ始まっていないはずの仕事（見積 180）
    task("late", "root", { StartDate: "2026-12-07", EndDate: "2026-12-11", AssignedManHour: 180 }),
    // 中止した仕事は数えない
    task("gone", "root", { StartDate: "2026-11-23", EndDate: "2026-11-27", AssignedManHour: 600, Status: "Abort" }),
  ];
  const planned = plannedProgressMap(tasks, { today: "2026-12-01", holidays: [] });
  assert.equal(planned.get("early"), 100);
  assert.equal(planned.get("late"), 0);
  assert.equal(planned.get("root"), 25);
});

test("pie parts split into on-plan, ahead or behind, and the rest", () => {
  assert.deepEqual(paceParts({ actual: 40, planned: 60 }), { done: 40, ahead: 0, behind: 20, rest: 40 });
  assert.deepEqual(paceParts({ actual: 70, planned: 50 }), { done: 50, ahead: 20, behind: 0, rest: 30 });
  assert.deepEqual(paceParts({ actual: 100, planned: 100 }), { done: 100, ahead: 0, behind: 0, rest: 0 });
  assert.equal(paceText({ actual: 40, planned: 60 }), "予定より 20% 不足");
  assert.equal(paceText({ actual: 70, planned: 50 }), "予定より 20% 先");
  assert.equal(paceText({ actual: 50.2, planned: 49.8 }), "予定どおり");
});

test("sweets and areas carry the planned progress only when a calendar is given", () => {
  const tasks = [
    task("area", null, { StartDate: "2026-11-30", EndDate: "2026-12-04", ProgressRate: 10 }),
    task("sweet", "area", { StartDate: "2026-11-30", EndDate: "2026-12-04", ProgressRate: 10 }),
  ];
  const withCalendar = buildProjectColony(tasks, [user], [], "u1", null, false, {}, { today: "2026-12-01", holidays: [] });
  const food = withCalendar.world.foods.find((f) => f.id === "sweet");
  assert.deepEqual(food.pace, { actual: 10, planned: 40 });
  assert.equal(withCalendar.world.marks.find((m) => m.id === "area").summary.planned, 40);
  const without = buildProjectColony(tasks, [user], [], "u1", null, false, {});
  assert.equal(without.world.foods.find((f) => f.id === "sweet").pace, undefined);
});
