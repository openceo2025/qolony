import test from "node:test";
import assert from "node:assert/strict";
import {
  AREA_MIN,
  GRID,
  NEST_ZONE,
  areaProblem,
  boxFromDrag,
  boxesOverlap,
  clampInto,
  distanceToPolyline,
  erasedMessage,
  grabAt,
  moveBox,
  policyTouched,
  resizeBox,
  simplifyStroke,
  strokeLength,
} from "../src/colony/groundEdit.ts";

test("引いた枠は格子にそろう。どちら向きに引いても同じ枠になる", () => {
  const box = boxFromDrag({ x: 1012, y: 488 }, { x: 612, y: 141 });
  assert.deepEqual(box, { x: 600, y: 150, w: 400, h: 350 });
  assert.deepEqual(boxFromDrag({ x: 612, y: 141 }, { x: 1012, y: 488 }), box);
  for (const v of Object.values(box)) assert.equal(v % GRID, 0);
});

test("エリアは狭すぎ・巣の入口・ほかのエリアとの重なりを理由つきで断る。辺が接するだけなら置ける", () => {
  const other = { x: 400, y: 0, w: 400, h: 300 };
  assert.match(areaProblem({ x: 1000, y: 0, w: 300, h: 100 }, []), /小さく/);
  assert.match(areaProblem({ x: -100, y: -50, w: 400, h: 300 }, []), /巣の入口/);
  assert.match(areaProblem({ x: 500, y: 100, w: 400, h: 300 }, [other]), /重なります/);
  assert.equal(areaProblem({ x: 800, y: 0, w: 400, h: 300 }, [other]), null);
  assert.equal(boxesOverlap({ x: 800, y: 0, w: 400, h: 300 }, other), false);
  assert.equal(boxesOverlap(NEST_ZONE, NEST_ZONE), true);
});

test("枠の角・辺・内側で、つかんだ所が分かる", () => {
  const box = { x: 0, y: 0, w: 400, h: 300 };
  assert.equal(grabAt(box, { x: 2, y: 3 }, 10), "nw");
  assert.equal(grabAt(box, { x: 398, y: 299 }, 10), "se");
  assert.equal(grabAt(box, { x: 200, y: -6 }, 10), "n");
  assert.equal(grabAt(box, { x: 405, y: 150 }, 10), "e");
  assert.equal(grabAt(box, { x: 200, y: 150 }, 10), "move");
  assert.equal(grabAt(box, { x: 600, y: 150 }, 10), null);
});

test("動かすと格子にそろい、大きさは変わらない", () => {
  assert.deepEqual(moveBox({ x: 13, y: 7, w: 410, h: 300 }, { x: 140, y: -60 }), { x: 150, y: -50, w: 410, h: 300 });
});

test("広げるのはいつでもできる。縮めるのはお菓子のある所と最小の広さまでで止まり、理由を返す", () => {
  const box = { x: 0, y: 0, w: 600, h: 400 };
  const contents = { x: 60, y: 80, w: 330, h: 120 };
  assert.deepEqual(resizeBox(box, "se", { x: 210, y: 90 }, contents), {
    box: { x: 0, y: 0, w: 800, h: 500 },
    blocked: null,
  });
  // 右の辺をお菓子の内側まで引き込もうとしても、お菓子の外の格子で止まる。
  const right = resizeBox(box, "e", { x: -400, y: 0 }, contents);
  assert.equal(right.blocked, "contents");
  assert.equal(right.box.x + right.box.w, 400);
  // 上の辺も同じ。
  const top = resizeBox(box, "n", { x: 0, y: 300 }, contents);
  assert.equal(top.blocked, "contents");
  assert.equal(top.box.y, 50);
  // お菓子が無くても、お菓子を1つ置ける広さより小さくはならない。
  const empty = resizeBox(box, "sw", { x: 500, y: -350 }, null);
  assert.equal(empty.blocked, "min");
  assert.ok(empty.box.w >= AREA_MIN.w && empty.box.h >= AREA_MIN.h);
  assert.equal(empty.box.x + empty.box.w, 600);
});

test("お菓子の中心はエリアの縁から少し内側に収める", () => {
  const box = { x: 0, y: 0, w: 400, h: 300 };
  assert.deepEqual(clampInto(box, { x: -50, y: 400 }), { x: 46, y: 254 });
  assert.deepEqual(clampInto(box, { x: 200, y: 150 }), { x: 200, y: 150 });
});

test("チョークの線は端を残して間引き、400点を超えない。線に近い点を当てられる", () => {
  const wave = Array.from({ length: 3000 }, (_, i) => ({ x: i, y: Math.sin(i / 40) * 60 }));
  const line = simplifyStroke(wave, 0.5);
  assert.ok(line.length <= 400 && line.length > 10);
  assert.deepEqual(line[0], wave[0]);
  assert.deepEqual(line[line.length - 1], wave[wave.length - 1]);
  const straight = simplifyStroke([{ x: 0, y: 0 }, { x: 50, y: 0.2 }, { x: 100, y: 0 }], 1);
  assert.equal(straight.length, 2);
  assert.equal(strokeLength(straight), 100);
  assert.ok(distanceToPolyline({ x: 50, y: 4 }, straight) < 5);
  assert.ok(distanceToPolyline({ x: 50, y: 40 }, straight) > 30);
});

test("消しゴムは線のそばと字の箱に触れたものだけ消す（半径の分だけ広く拾う）", () => {
  const width = (text, size) => text.length * size;
  const line = { Kind: "line", Text: "", X: 0, Y: 0, Size: 1, Points: [[0, 0], [100, 0]] };
  assert.equal(policyTouched(line, { x: 50, y: 10 }, 8, width), true);
  assert.equal(policyTouched(line, { x: 50, y: 30 }, 8, width), false);
  // 字は X を中心に幅いっぱい、基準線 Y から上へ字の高さ（46 × Size）。
  const word = { Kind: "text", Text: "安全", X: 500, Y: 200, Size: 1, Points: [] };
  assert.equal(policyTouched(word, { x: 500, y: 180 }, 0, width), true);
  assert.equal(policyTouched(word, { x: 545, y: 180 }, 0, width), true);
  assert.equal(policyTouched(word, { x: 560, y: 180 }, 0, width), false);
  assert.equal(policyTouched(word, { x: 560, y: 180 }, 20, width), true);
  assert.equal(policyTouched(word, { x: 500, y: 120 }, 0, width), false);
  assert.equal(policyTouched({ ...word, Text: "" }, { x: 500, y: 180 }, 50, width), false);
});

test("消したあとの一言は、線と字の数を分けて言う", () => {
  assert.equal(erasedMessage([{ Kind: "line" }, { Kind: "line" }, { Kind: "text" }]), "線を2本と字を1つ消しました");
  assert.equal(erasedMessage([{ Kind: "text" }]), "字を1つ消しました");
  assert.equal(erasedMessage([]), "消せる線や字がありませんでした");
});