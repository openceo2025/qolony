import test from "node:test";
import assert from "node:assert/strict";
import {
  AREA_UNDO_LIMIT,
  areaUndoMessage,
  clearOf,
  frozenAreas,
  isUndoKey,
  pushAreaUndo,
  remapAreaUndo,
} from "../src/colony/areaUndo.ts";
import { boxesOverlap } from "../src/colony/groundEdit.ts";
import { buildProjectColony } from "../src/colony/liveModel.ts";

const box = { x: 0, y: 0, w: 300, h: 300 };

test("pushAreaUndo keeps the newest entries up to the limit", () => {
  let stack = [];
  for (let i = 0; i < AREA_UNDO_LIMIT + 5; i++) stack = pushAreaUndo(stack, { kind: "draft", box: { ...box, x: i } });
  assert.equal(stack.length, AREA_UNDO_LIMIT);
  assert.equal(stack[0].box.x, 5);
  assert.equal(stack[stack.length - 1].box.x, AREA_UNDO_LIMIT + 4);
});

test("remapAreaUndo points earlier edits at the recreated area", () => {
  const stack = [
    { kind: "frame", id: "old", name: "A", box, sweets: [] },
    { kind: "created", id: "other", name: "B" },
    { kind: "draft", box },
  ];
  const next = remapAreaUndo(stack, "old", "new");
  assert.equal(next[0].id, "new");
  assert.equal(next[1].id, "other");
  assert.deepEqual(next[2], stack[2]);
});

test("areaUndoMessage names the area", () => {
  assert.equal(areaUndoMessage({ kind: "deleted", id: "a", name: "営業", endDate: "2026-12-31", box }), "エリア「営業」を元に戻しました");
  assert.equal(areaUndoMessage({ kind: "draft", box }), "捨てた枠を元に戻しました");
});

test("isUndoKey accepts Ctrl+Z and Cmd+Z but not redo", () => {
  const base = { key: "z", ctrlKey: false, metaKey: false, shiftKey: false, altKey: false };
  assert.equal(isUndoKey({ ...base, ctrlKey: true }), true);
  assert.equal(isUndoKey({ ...base, metaKey: true, key: "Z" }), true);
  assert.equal(isUndoKey({ ...base, ctrlKey: true, shiftKey: true }), false);
  assert.equal(isUndoKey(base), false);
});

// 消した跡へ隣のエリアが詰まり、Ctrl+Z が「ほかのエリアと重なります」で断られた（2026-12-29）。
const user = { Id: "u", Name: "山田", IsTopManager: true, IsActive: true };
const task = (Id, ParentTaskId = null) => ({
  Id,
  Name: Id,
  ParentTaskId,
  Status: "NotStart",
  ProgressRate: 0,
  AssignedManHour: 60,
  ActualManHour: 0,
  AssigneeUserId: "u",
  CreatorUserId: "u",
  StartDate: "2026-12-01",
  EndDate: "2026-12-31",
  WbsSortOrder: 0,
  IQuavisSyncExcluded: false,
});
const spot = (b) => ({ X: b.x, Y: b.y, W: b.w, H: b.h });
const areasOf = (rows, placements) => buildProjectColony(rows, [user], [], "u", null, false, placements).areas;
const auto = [task("auto"), task("auto-1", "auto")];

test("frozenAreas keeps the neighbours still so a deleted area fits back into its frame", () => {
  // 自動で並ぶエリアがいちばん先に入る所へ、消すエリアを置いておく。
  const gone = { ...areasOf(auto, {})[0].box };
  const before = areasOf([...auto, task("gone")], { gone: spot(gone) });
  const neighbour = before.find((a) => a.id === "auto");
  assert.equal(neighbour.placed, false);
  assert.equal(boxesOverlap(neighbour.box, gone), false);

  // 固めずに消すと、隣が消した跡へ入ってくる（起きていたこと）。
  assert.equal(boxesOverlap(areasOf(auto, {})[0].box, gone), true);

  // 見えている枠を固めてから消すと、隣は動かず、元の枠が空いたまま残る。
  const keep = frozenAreas(before, new Set(["gone"]));
  assert.deepEqual(keep, [{ task_id: "auto", ...neighbour.box }]);
  const after = areasOf(auto, Object.fromEntries(keep.map((f) => [f.task_id, spot(f)])))[0];
  assert.deepEqual(after.box, neighbour.box);
  assert.equal(boxesOverlap(after.box, gone), false);
});

test("frozenAreas leaves out areas that already have a place", () => {
  const areas = [
    { id: "placed", box, placed: true },
    { id: "auto", box: { ...box, x: 900 }, placed: false },
  ];
  assert.deepEqual(frozenAreas(areas).map((f) => f.task_id), ["auto"]);
});

test("clearOf lets go of areas that slipped into the frame being restored", () => {
  const frames = [
    { task_id: "in-the-way", ...box, x: 100 },
    { task_id: "touching", ...box, x: 300 },
  ];
  assert.deepEqual(clearOf(frames, box).map((f) => f.task_id), ["touching"]);
  assert.equal(clearOf(frames, null).length, 2);
});
