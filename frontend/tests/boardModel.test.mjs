import test from "node:test";
import assert from "node:assert/strict";
import {
  buildWorkTree,
  dayNumber,
  gapSeries,
  leafActual,
  leafPlan,
  leavesOf,
  nodesAtDepth,
  pathOf,
  personStat,
  summarize,
  summarizeAll,
  summarizeNode,
  teamStat,
  touchedBy,
  workdayCounter,
} from "../src/board/model.ts";

const FIELDS = ["Id", "ParentId", "Name", "AssigneeId", "Start", "End", "Assigned", "Est", "Actual", "ActualTotal", "Status", "Progress", "CompletedOn", "FirstWork", "Order"];
const row = (id, parent, extra = {}) => {
  const r = {
    Id: id, ParentId: parent, Name: id, AssigneeId: "u1", Start: "2026-11-30", End: "2026-12-04",
    Assigned: 600, Est: 600, Actual: 0, ActualTotal: 0, Status: "NotStart", Progress: 0, CompletedOn: null, FirstWork: null, Order: 0, ...extra,
  };
  return FIELDS.map((f) => r[f]);
};
const work = (rows, today = "2026-12-02", holidays = []) => ({ Today: today, Holidays: holidays, Fields: FIELDS, Tasks: rows, Users: { u1: "山田", u2: "田中" } });

test("tree links children, sorts by WBS order and measures depth", () => {
  const tree = buildWorkTree(work([
    row("area", null, { Order: 1 }),
    row("b", "area", { Order: 2 }),
    row("a", "area", { Order: 1 }),
    row("a1", "a"),
    row("orphan", "missing"),
  ]));
  assert.deepEqual(tree.roots, ["orphan", "area"].sort((x, y) => (x === "area" ? 1 : -1)));
  assert.deepEqual(tree.nodes.get("area").children, ["a", "b"]);
  assert.equal(tree.nodes.get("a1").depth, 3);
  assert.equal(tree.maxDepth, 3);
  assert.deepEqual(nodesAtDepth(tree, 2).map((n) => n.id).sort(), ["a", "b"]);
  assert.deepEqual(nodesAtDepth(tree, 0).map((n) => n.id).sort(), ["a1", "b", "orphan"]);
  assert.deepEqual(pathOf(tree, tree.nodes.get("a1")), ["area", "a"]);
});

test("leaves skip aborted work", () => {
  const tree = buildWorkTree(work([row("area", null), row("x", "area"), row("y", "area", { Status: "Abort" })]));
  assert.deepEqual(leavesOf(tree, "area").map((n) => n.id), ["x"]);
});

test("plan counts workdays and treats today as finished", () => {
  const tree = buildWorkTree(work([row("x", null)], "2026-12-02", ["2026-12-03"]));
  const x = tree.nodes.get("x");
  assert.equal(leafPlan(tree, x, dayNumber("2026-11-29")), 0);
  // 11/30〜12/4 の稼働日は休日を引いて4日。12/2 までに3日
  assert.equal(leafPlan(tree, x, dayNumber("2026-12-02")), 75);
  assert.equal(leafPlan(tree, x, dayNumber("2026-12-04")), 100);
  assert.equal(workdayCounter([])(dayNumber("2026-11-30"), dayNumber("2026-12-06")), 5);
});

test("past progress is spread from the first work day to completion or today", () => {
  const tree = buildWorkTree(work([
    row("done", null, { Start: "2026-11-20", Status: "Completion", Progress: 100, CompletedOn: "2026-11-30" }),
    row("doing", null, { Start: "2026-11-22", Status: "DuringStart", Progress: 50 }),
  ]));
  const done = tree.nodes.get("done"), doing = tree.nodes.get("doing");
  assert.equal(leafActual(tree, done, dayNumber("2026-11-25")), 50);
  assert.equal(leafActual(tree, done, dayNumber("2026-11-30")), 100);
  assert.equal(leafActual(tree, doing, dayNumber("2026-11-26")), 20);
  assert.equal(leafActual(tree, doing, tree.today), 50);
  assert.equal(leafActual(tree, doing, dayNumber("2026-11-20")), 0);
});

test("summaries use the server progress and the agreed red/amber/green rules", () => {
  // 12/2 時点の予定は 60%（11/30〜12/4 の5日のうち3日）
  const tree = buildWorkTree(work([
    row("late", null, { Progress: 40 }),
    row("slightly", null, { Progress: 53 }),
    row("fine", null, { Progress: 60 }),
    row("past", null, { End: "2026-12-01", Progress: 90 }),
    row("done", null, { Status: "Completion", Progress: 100, CompletedOn: "2026-12-01" }),
  ]));
  const state = (id) => summarizeNode(tree, id).state;
  assert.equal(state("late"), "bad");
  assert.equal(state("slightly"), "warn");
  assert.equal(state("fine"), "ok");
  assert.equal(state("past"), "bad");
  assert.equal(state("done"), "done");
  const s = summarizeNode(tree, "late");
  assert.equal(Math.round(s.plan), 60);
  assert.equal(Math.round(s.gap), -20);
});

test("estimate efficiency compares earned estimate with actual minutes", () => {
  const tree = buildWorkTree(work([row("area", null, { ActualTotal: 600 }), row("x", "area", { Status: "Completion", Progress: 100, CompletedOn: "2026-12-01", Actual: 600, ActualTotal: 600, Assigned: 480, Est: 480 })]));
  const s = summarizeNode(tree, "area");
  assert.equal(s.ev, 480);
  assert.equal(s.ac, 600);
  assert.equal(s.eff, 0.8);
});

test("without any estimate, progress counts finished tasks instead of the parent's own status", () => {
  const z = { Assigned: 0, Est: 0 };
  const tree = buildWorkTree(work([
    row("area", null, { ...z, Status: "DuringStart", Progress: 0 }),
    row("a", "area", { ...z, Status: "Completion", Progress: 100, CompletedOn: "2026-12-01" }),
    row("b", "area", { ...z, Status: "Completion", Progress: 100, CompletedOn: "2026-12-01" }),
    row("c", "area", { ...z }),
    row("d", "area", { ...z }),
  ]));
  assert.equal(tree.noEstimates, true);
  assert.equal(summarizeNode(tree, "area").actual, 50);
  // 見積があるときはサーバーの進捗率（WBS と同じ数字）を使う
  const withEst = buildWorkTree(work([row("area", null, { Progress: 30 }), row("a", "area", { Progress: 30 })]));
  assert.equal(withEst.noEstimates, false);
  assert.equal(summarizeNode(withEst, "area").actual, 30);
});

test("company summary and gap series cover every root", () => {
  const tree = buildWorkTree(work([row("a", null, { Progress: 40 }), row("b", null, { Progress: 80 })]));
  const all = summarizeAll(tree, "会社全体", tree.roots);
  assert.equal(Math.round(all.actual), 60);
  const gaps = gapSeries(tree, all, [tree.today]);
  assert.equal(Math.round(gaps[0]), 0);
});

test("my rooms' work marks every ancestor of a task my people own", () => {
  const tree = buildWorkTree(work([row("area", null), row("mid", "area"), row("mine", "mid", { AssigneeId: "u2" }), row("other", "area")]));
  const hit = touchedBy(tree, new Set(["u2"]));
  assert.deepEqual([...hit].sort(), ["area", "mid", "mine"]);
});

const people = {
  Weeks: ["2026-11-16", "2026-11-23", "2026-11-30", "2026-12-07"],
  Now: 2,
  Periods: { week: [1], month: [0, 1], quarter: [0, 1] },
  ViewerRole: "president",
  People: [
    { Id: "u1", Name: "山田", Role: "chief", Teams: ["t"], Cap: [2400, 2400, 2400, 2400], Worked: [2400, 3000, 600, null], Planned: [null, null, 1500, 2600], Output: [600, 1200, 0, 0], Speed: { week: 120, month: 110, quarter: 110 }, Teach: { week: 30, month: 60, quarter: 60 } },
    { Id: "u2", Name: "田中", Role: "member", Teams: ["t"], Cap: [2400, 2400, 2400, 2400], Worked: [1200, 1200, 0, null], Planned: [null, null, 600, 600], Output: [0, 600, 0, 0], Speed: { week: 100, month: 100, quarter: 100 }, Teach: { week: 0, month: 0, quarter: 0 } },
  ],
  Teams: [{ Id: "t", Name: "設計一課", Members: ["u1", "u2"] }],
};

test("person numbers sum the chosen weeks and count only the part over capacity", () => {
  const s = personStat(people, people.People[0], "month");
  assert.equal(s.cap, 4800);
  assert.equal(s.worked, 5400);
  assert.equal(s.over, 600);
  assert.equal(s.output, 1800);
  assert.equal(s.util, 5400 / 4800);
  assert.equal(s.speed, 110);
  // 今週は働いた分 + 残りの予定、先は予定だけ
  assert.equal(s.weekLoad(2), (600 + 1500) / 2400);
  assert.equal(s.weekLoad(3), 2600 / 2400);
  assert.equal(s.weekLoad(0), 1);
});

test("team numbers add members and weigh speed by output", () => {
  const t = teamStat(people, people.Teams[0], "month");
  assert.equal(t.count, 2);
  assert.equal(t.output, 2400);
  assert.equal(t.perPerson, 1200);
  assert.equal(Math.round(t.speed), Math.round((110 * 1800 + 100 * 600) / 2400));
  assert.equal(t.weekLoad(1), (3000 + 1200) / 4800);
});
