import test from "node:test";
import assert from "node:assert/strict";
import {
  TOPICS,
  TaskMirror,
  changedTopics,
  databaseChanged,
  queriesForTopics,
  workDelay,
} from "../src/lib/changeFeed.ts";

// 2026-12-10 社長指摘: 編集していなくても数秒ごとにサーバーへ問い合わせていた。
// 今は「変わった種類」の知らせを受けて、その種類のデータだけ読み直す。タスク一覧は差分だけ受け取る。

const snap = (versions, boot = "b1", db = "demo.db") => ({ boot, db, versions });

test("初めての知らせでは読み直さない。番号が動いた種類だけ読み直す", () => {
  assert.deepEqual(changedTopics(null, snap({ tasks: 3 })), []);
  const before = snap({ tasks: 3, colony: 1, work: 7 });
  assert.deepEqual(changedTopics(before, snap({ tasks: 3, colony: 1, work: 7 })), []);
  assert.deepEqual(changedTopics(before, snap({ tasks: 4, colony: 1, work: 9 })), ["tasks", "work"]);
  // サーバーを起動し直すと番号が振り直されるので、全部読み直す。
  assert.deepEqual(changedTopics(before, snap({ tasks: 0 }, "b2")), [...TOPICS]);
});

test("使っている DB が変わったら気づく（初めての知らせでは比べない）", () => {
  assert.equal(databaseChanged(null, snap({}, "b1", "a.db")), false);
  assert.equal(databaseChanged(snap({}, "b1", "a.db"), snap({}, "b1", "a.db")), false);
  assert.equal(databaseChanged(snap({}, "b1", "a.db"), snap({}, "b2", "b.db")), true);
});

test("種類ごとに読み直すデータ。開いていないタブの分は印が付くだけ", () => {
  assert.ok(queriesForTopics(["tasks"]).includes("tasks"));
  assert.ok(!queriesForTopics(["tasks"]).includes("iquavisConflicts"));
  assert.deepEqual(queriesForTopics(["sync"]), ["syncStatus", "iquavisConflicts"]);
  assert.deepEqual(queriesForTopics(["colony"]), ["colony-org", "colony-contributions", "colony-achievements"]);
  // 重ねても1回ずつ。
  const both = queriesForTopics(["colony", "members"]);
  assert.equal(both.length, new Set(both).size);
  assert.ok(both.includes("members") && both.includes("meta"));
});

test("他人のタイマー操作で業務時間を読み直すのは30秒に1回まで", () => {
  assert.equal(workDelay(null, 1_000), 0);
  assert.equal(workDelay(1_000, 11_000), 20_000);
  assert.equal(workDelay(1_000, 40_000), 0);
});

const task = (Id, EndDate, CreateDate, extra = {}) => ({ Id, EndDate, CreateDate, Name: Id, ...extra });

test("タスク一覧の写し: 差分を当てても、サーバーと同じ並び（期日→作成日時）になる", () => {
  const mirror = new TaskMirror();
  assert.equal(mirror.cursor(), null);
  const a = task("a", "2026-12-01", "2026-01-01T09:00:00");
  const b = task("b", "2026-12-05", "2026-01-01T09:00:00");
  const c = task("c", "2026-12-09", "2026-01-01T09:00:00");
  const first = mirror.apply({ key: "k1", version: 1, full: true, tasks: [a, b, c], deleted: [] });
  assert.deepEqual(first.map((t) => t.Id), ["a", "b", "c"]);
  assert.deepEqual(mirror.cursor(), { key: "k1", since: 1 });

  // 何も変わっていなければ同じ配列を返す（画面は描き直さない）。
  assert.equal(mirror.apply({ key: "k1", version: 1, full: false, tasks: [], deleted: [] }), first);

  // 名前だけ変わった: 並びはそのまま、ほかのタスクは同じもの。
  const b2 = { ...b, Name: "b2" };
  const second = mirror.apply({ key: "k1", version: 2, full: false, tasks: [b2], deleted: [] });
  assert.deepEqual(second.map((t) => t.Name), ["a", "b2", "c"]);
  assert.equal(second[0], a);
  assert.equal(second[2], c);

  // 新しいタスクは期日の位置へ、期日が変わったタスクは並び直す、消えたタスクは除く。
  const d = task("d", "2026-12-03", "2026-02-01T10:00:00");
  const a2 = { ...a, EndDate: "2026-12-31" };
  const third = mirror.apply({ key: "k1", version: 4, full: false, tasks: [d, a2], deleted: ["c"] });
  assert.deepEqual(third.map((t) => t.Id), ["d", "b", "a"]);
  assert.deepEqual(mirror.cursor(), { key: "k1", since: 4 });

  // 同じ期日なら作成日時の順。
  const e = task("e", "2026-12-05", "2025-12-31T23:59:59.5");
  assert.deepEqual(
    mirror.apply({ key: "k1", version: 5, full: false, tasks: [e], deleted: [] }).map((t) => t.Id),
    ["d", "e", "b", "a"]
  );

  // 全件が来たら（サーバーを起動し直した等）作り直す。
  const reset = mirror.apply({ key: "k2", version: 1, full: true, tasks: [c], deleted: [] });
  assert.deepEqual(reset.map((t) => t.Id), ["c"]);
  assert.deepEqual(mirror.cursor(), { key: "k2", since: 1 });
});

test("写しは画面のキャッシュとは別。保存に失敗した楽観更新を差分の外に残さない", () => {
  const mirror = new TaskMirror();
  const a = task("a", "2026-12-01", "2026-01-01T09:00:00", { Status: "NotStart" });
  const cached = mirror.apply({ key: "k", version: 1, full: true, tasks: [a], deleted: [] });
  // 画面が楽観更新でキャッシュを書き換えた（完了にした）が、保存は失敗した。
  const optimistic = cached.map((t) => ({ ...t, Status: "Completion" }));
  assert.equal(optimistic[0].Status, "Completion");
  // サーバーでは何も変わっていないので差分は空。読み直した結果はサーバーの値に戻る。
  const refreshed = mirror.apply({ key: "k", version: 1, full: false, tasks: [], deleted: [] });
  assert.equal(refreshed[0].Status, "NotStart");
});

test("写し: 先に出した読み込みの古い返事が遅れて届いても、新しい行を古い行に戻さない", () => {
  const mirror = new TaskMirror();
  const a = task("a", "2026-12-01", "2026-01-01T09:00:00", { Status: "NotStart" });
  mirror.apply({ key: "k", version: 1, full: true, tasks: [a], deleted: [] });
  // 2つの読み込みが同じ版 1 から出た。あとの方（版 3）が先に返ってきた。
  const newer = mirror.apply({ key: "k", version: 3, full: false, tasks: [{ ...a, Status: "Completion" }], deleted: [] });
  // 遅れて届いた先の方（版 2）は捨てる。
  const late = mirror.apply({ key: "k", version: 2, full: false, tasks: [{ ...a, Status: "DuringStart" }], deleted: [] });
  assert.equal(late, newer);
  assert.equal(late[0].Status, "Completion");
  assert.deepEqual(mirror.cursor(), { key: "k", since: 3 });
  // 別の覚え（サーバーを起動し直した）なら、版が小さくても全件で作り直す。
  const reset = mirror.apply({ key: "k2", version: 1, full: true, tasks: [a], deleted: [] });
  assert.equal(reset[0].Status, "NotStart");
});

test("写し: 「更新」の印は次の読み込み1回だけに付く", () => {
  const mirror = new TaskMirror();
  assert.equal(mirror.takeForce(), false);
  mirror.forceNext = true;
  assert.equal(mirror.takeForce(), true);
  assert.equal(mirror.takeForce(), false);
});
