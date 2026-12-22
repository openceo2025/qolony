// エリア編集の「元に戻す」（2026-12-22 社長要望: 編集中のエリアを Delete で消せるように。もちろん、やりなおしはきくように）。
// 戻せるのは、このエリア編集で自分がした操作だけ: 枠を動かす・大きさを変える、エリアを作る、エリアを消す、引いたばかりの枠を捨てる。
// どう戻すかの判断だけを純粋関数で持ち、サーバーへの送信は画面（ColonyView）が行う。
// node のテストで実行時 import を避けるため、型の import だけ。
import type { Box, Point } from "./model";

export type AreaUndo =
  /** 枠を動かした・大きさを変えた。box = 前の枠、sweets = 一緒に動かした中のお菓子の前の場所。 */
  | { kind: "frame"; id: string; name: string; box: Box; sweets: { id: string; at: Point }[] }
  /** エリアを作った。戻す = 消す（中が空のときだけ消える）。 */
  | { kind: "created"; id: string; name: string }
  /** エリアを消した。戻す = 同じ名前・期日・枠で作り直す（作り直したエリアは新しいID）。 */
  | { kind: "deleted"; id: string; name: string; endDate: string; box: Box | null }
  /** 名前を付ける前の枠を捨てた。戻す = その枠をもう一度出す。 */
  | { kind: "draft"; box: Box };

/** 覚えておく数。古いものから捨てる。 */
export const AREA_UNDO_LIMIT = 30;

export function pushAreaUndo(stack: AreaUndo[], entry: AreaUndo): AreaUndo[] {
  const next = [...stack, entry];
  return next.length > AREA_UNDO_LIMIT ? next.slice(next.length - AREA_UNDO_LIMIT) : next;
}

/**
 * 消したエリアを作り直すとIDが変わる。それより前の操作（枠の移動など）が古いIDを指したままだと戻せないので、
 * 新しいIDへ付け替える。
 */
export function remapAreaUndo(stack: AreaUndo[], fromId: string, toId: string): AreaUndo[] {
  return stack.map((entry) => ("id" in entry && entry.id === fromId ? { ...entry, id: toId } : entry));
}

/** 戻したあとに出す一言。 */
export function areaUndoMessage(entry: AreaUndo): string {
  switch (entry.kind) {
    case "frame":
      return `エリア「${entry.name}」の枠を元に戻しました`;
    case "created":
      return `作ったエリア「${entry.name}」を取り消しました`;
    case "deleted":
      return `エリア「${entry.name}」を元に戻しました`;
    case "draft":
      return "捨てた枠を元に戻しました";
  }
}

/** 戻せるものが無いときの一言。 */
export const NOTHING_TO_UNDO = "元に戻せる操作がありません";

/** Ctrl+Z（Mac は ⌘Z）か。Shift 付き（やり直し）は扱わない。 */
export function isUndoKey(event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">): boolean {
  return (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "z";
}
