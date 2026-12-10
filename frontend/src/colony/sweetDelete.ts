import type { Task } from "../types";

// お菓子を消す（2026-12-10 社長要望: 置いたけれどやっぱり要らないとき）。
// サーバーの backend/app/tms_core/domain/colony.py（can_delete_sweet / deletion_problem）と同じ決まり・同じ文面。
// 最終判定はサーバー（タイマー・実績の記録はサーバーにしか無い）。ここは「消しますか？」を出す前に、
// 消せないと分かっているものの理由をすぐ出すために使う。node のテストで実行時 import を避けるため、型の import だけ。

export interface DeleteContext {
  actor: string;
  /** 課長以上（エリアを編集できる人）。 */
  manager: boolean;
  /** タイマーで計っているタスク。 */
  timing: Set<string>;
}

/** 消すタスクと、その下のタスクすべて。 */
export function subtreeOf(tasks: Task[], rootId: string): Task[] {
  const children = new Map<string, Task[]>();
  for (const t of tasks) if (t.ParentTaskId) children.set(t.ParentTaskId, [...(children.get(t.ParentTaskId) ?? []), t]);
  const byId = new Map(tasks.map((t) => [t.Id, t]));
  const out: Task[] = [];
  const stack = byId.has(rootId) ? [byId.get(rootId)!] : [];
  const seen = new Set<string>();
  while (stack.length) {
    const t = stack.pop()!;
    if (seen.has(t.Id)) continue;
    seen.add(t.Id);
    out.push(t);
    stack.push(...(children.get(t.Id) ?? []));
  }
  return out;
}

/** 消せない理由。消せそうなら null（「消しますか？」を出す）。label は「」でくくったお菓子の名前。 */
export function deleteRefusal(tasks: Task[], taskId: string, label: string, ctx: DeleteContext): string | null {
  const byId = new Map(tasks.map((t) => [t.Id, t]));
  const task = byId.get(taskId);
  if (!task) return "お菓子が見つかりません。もう消えているかもしれません";
  const parent = task.ParentTaskId ? byId.get(task.ParentTaskId) : undefined;
  if (!parent) return `${label}はエリア（一番上のタスク）なので、ここでは消せません`;
  // 置いた人: このタスクと、エリアより下の祖先（それを含むお菓子）を作った人。
  const creators = new Set<string>();
  let current: Task | undefined = task;
  for (let guard = 0; current && guard < 256; guard++) {
    creators.add(current.CreatorUserId);
    const up: Task | undefined = current.ParentTaskId ? byId.get(current.ParentTaskId) : undefined;
    if (!up || !up.ParentTaskId || !byId.has(up.ParentTaskId)) break;
    current = up;
  }
  if (!ctx.manager && !creators.has(ctx.actor)) return `${label}を消せるのは、置いた人と課長以上です`;
  const items = subtreeOf(tasks, taskId);
  if (items.some((t) => (t.IQuavisTaskId ?? "").trim()))
    return `${label}は iQUAVIS とつながっているので消せません。やめるときは中止にしてください`;
  if (items.some((t) => ctx.timing.has(t.Id)))
    return `${label}はタイマーで計っている仕事があるので消せません。タイマーを止めてから中止にしてください`;
  if (items.some((t) => t.Status === "Completion"))
    return `${label}には完了した仕事があるので消せません（成果として残します）。やめるときは中止にしてください`;
  if (items.some((t) => t.Status === "DuringStart" || (t.ActualManHour || 0) > 0))
    return `${label}には着手した・実績のある仕事があるので消せません。やめるときは中止にしてください`;
  return null;
}
