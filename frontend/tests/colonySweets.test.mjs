import test from "node:test";
import assert from "node:assert/strict";
import {
  kindBySize,
  kindForHeight,
  standSpots,
  sweetEdgeGap,
  sweetFrame,
  sweetRegions,
  sweetRules,
  sweetSize,
} from "../src/colony/liveModel.ts";
import { deleteRefusal, subtreeOf } from "../src/colony/sweetDelete.ts";

// 2026-12-10 社長要望: 板チョコより大きいお菓子を4つ足す・お菓子を消せるようにする・担当のアリが期日の札を隠さない。

test("お菓子は8種類。板チョコより大きい4つは手持ちから置いたときだけ（深さでは板チョコまで）", () => {
  assert.deepEqual(kindBySize, [
    "crumb",
    "sugar",
    "bonbon",
    "chocolate",
    "rollcake",
    "wholecake",
    "watermelon",
    "candyhouse",
  ]);
  assert.equal(kindForHeight(9), "chocolate");
  assert.deepEqual(
    [4, 5, 6, 7].map((size) => kindForHeight(0, size)),
    ["rollcake", "wholecake", "watermelon", "candyhouse"],
  );
  // 割って深くなっても、置いたときの大きさより小さく見せない。範囲の外は一番大きいものにそろえる。
  assert.equal(kindForHeight(3, 5), "wholecake");
  assert.equal(kindForHeight(0, 99), "candyhouse");
  for (const kind of ["rollcake", "wholecake", "watermelon", "candyhouse"]) assert.equal(sweetRules[kind].levels, 3);
});

test("一つ上のお菓子ほど大きい。一番大きいお菓子の家も、一番小さいエリア（300×260）に収まる", () => {
  const sizes = kindBySize.map((kind) => sweetSize({ kind }));
  const halves = kindBySize.map((kind) => sweetFrame[kind].half);
  for (let i = 1; i < kindBySize.length; i++) {
    assert.ok(sizes[i] > sizes[i - 1], `${kindBySize[i]} は ${kindBySize[i - 1]} より大きい`);
    assert.ok(halves[i] > halves[i - 1], `${kindBySize[i]} の絵は ${kindBySize[i - 1]} より幅が広い`);
  }
  const gap = sweetEdgeGap(sweetSize({ kind: "candyhouse" }));
  assert.ok(gap * 2 <= 260, "縁から離す幅の2倍が、エリアの最小の高さに収まる");
  // 小さいお菓子は今までどおり縁から 46 離すだけ。
  assert.equal(sweetEdgeGap(sweetSize({ kind: "crumb" })), 46);
});

test("大きなお菓子の区画: かけらが少ないうちは区画を分け合い、多すぎるとまとめて描く", () => {
  // 割る前は1つのかけらが全部の区画を受け持つ。かじった跡は最後の区画だけ。
  const whole = sweetRegions([["active"]], 6, 12);
  assert.equal(whole.length, 6);
  assert.ok(whole.every((region) => region.state === "active" && region.group === 0));
  assert.deepEqual(
    whole.map((region) => region.last),
    [false, false, false, false, false, true],
  );
  // 子2つ（3かけら）を6区画へ。子が変わるところで group が変わる（割れ目を入れる）。
  const split = sweetRegions([["done", "open"], ["active"]], 6, 12);
  assert.deepEqual(
    split.map((region) => `${region.group}:${region.state}`),
    ["0:done", "0:done", "0:open", "0:open", "1:active", "1:active"],
  );
  // 最大を超えたら隣どうしをまとめる。全部済みなら欠け、どれか着手なら着手。
  const many = sweetRegions([Array.from({ length: 24 }, (_, i) => (i < 4 ? "done" : i === 5 ? "active" : "open"))], 6, 12);
  assert.equal(many.length, 12);
  assert.deepEqual(
    many.slice(0, 4).map((region) => region.state),
    ["done", "done", "active", "open"],
  );
});

test("担当のアリは期日の札（残り○日）の下にも紋章を出さない。アリどうしも重ならない", () => {
  for (const kind of kindBySize) {
    const frame = sweetFrame[kind];
    const spots = standSpots(kind);
    const all = [...spots.eat, ...spots.wait, ...spots.carry];
    for (const spot of all) {
      // 札の真下（横幅 56 の内側）に立つアリは、紋章の上端（足元から 55 上）が札の下端より下に来る。
      if (Math.abs(spot.x) < 56) assert.ok(spot.y - 55 >= frame.lift + 15, `${kind}: (${spot.x}, ${spot.y})`);
    }
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        assert.ok(Math.hypot(all[i].x - all[j].x, all[i].y - all[j].y) >= 20, `${kind}: ${i} と ${j} が近すぎる`);
  }
});

let order = 0;
const task = (Id, ParentTaskId = null, fields = {}) => ({
  Id,
  Name: Id,
  ParentTaskId,
  Status: "NotStart",
  ActualManHour: 0,
  CreatorUserId: "placer",
  IQuavisTaskId: null,
  WbsSortOrder: order++,
  ...fields,
});
const rows = () => [
  task("area", null, { CreatorUserId: "boss" }),
  task("cake", "area"),
  task("piece-1", "cake", { CreatorUserId: "other" }),
  task("piece-2", "cake"),
];
const ctx = (actor, fields = {}) => ({ actor, manager: false, timing: new Set(), ...fields });

test("お菓子を消せるのは置いた人と課長以上。エリアはここでは消さない", () => {
  const tasks = rows();
  assert.deepEqual(
    subtreeOf(tasks, "cake").map((t) => t.Id).sort(),
    ["cake", "piece-1", "piece-2"],
  );
  assert.equal(deleteRefusal(tasks, "cake", "「cake」", ctx("placer")), null);
  // かけらは、それを含むお菓子を置いた人も消せる。
  assert.equal(deleteRefusal(tasks, "piece-1", "「piece-1」", ctx("placer")), null);
  assert.equal(deleteRefusal(tasks, "piece-1", "「piece-1」", ctx("other")), null);
  assert.equal(
    deleteRefusal(tasks, "cake", "「cake」", ctx("someone")),
    "「cake」を消せるのは、置いた人と課長以上です",
  );
  assert.equal(deleteRefusal(tasks, "cake", "「cake」", ctx("someone", { manager: true })), null);
  assert.equal(
    deleteRefusal(tasks, "area", "「area」", ctx("boss", { manager: true })),
    "「area」はエリア（一番上のタスク）なので、ここでは消せません",
  );
  assert.equal(deleteRefusal(tasks, "gone", "「gone」", ctx("placer")), "お菓子が見つかりません。もう消えているかもしれません");
});

test("着手した・完了した・iQUAVIS とつながった・計っているお菓子は消さない（中止にしてもらう）", () => {
  const withPiece = (fields) => rows().map((t) => (t.Id === "piece-2" ? { ...t, ...fields } : t));
  const refusal = (tasks, extra = {}) => deleteRefusal(tasks, "cake", "「cake」", ctx("placer", extra));
  assert.match(refusal(withPiece({ IQuavisTaskId: "IQ-1" })), /iQUAVIS とつながっている/);
  assert.match(refusal(rows(), { timing: new Set(["piece-2"]) }), /タイマーで計っている/);
  assert.match(refusal(withPiece({ Status: "Completion" })), /完了した仕事がある/);
  assert.match(refusal(withPiece({ Status: "DuringStart" })), /着手した・実績のある/);
  assert.match(refusal(withPiece({ ActualManHour: 15 })), /着手した・実績のある/);
  // 実績の無い中止は消せる（置いたけれど要らなかったもの）。
  assert.equal(refusal(withPiece({ Status: "Abort" })), null);
});
