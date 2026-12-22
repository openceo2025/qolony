import test from "node:test";
import assert from "node:assert/strict";
import {
  AREA_UNDO_LIMIT,
  areaUndoMessage,
  isUndoKey,
  pushAreaUndo,
  remapAreaUndo,
} from "../src/colony/areaUndo.ts";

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
