import type { TaskDelta } from "../api/client";
import type { Task } from "../types";

/**
 * データが変わったときだけ読み直すための決まり（2026-12-10 社長要望）。
 *
 * 以前は編集していなくても 5〜15 秒ごとに問い合わせていた（ヘルス・同期の状態・競合・タスク全件・本日の集計）。
 * 今はサーバーが「どの種類のデータが変わったか」を知らせの流れ（/api/changes/stream）で送り、
 * 画面はその種類のデータだけ読み直す。タスク一覧は前回からの差分だけ受け取る（TaskMirror）。
 * サーバー側は backend/app/change_feed.py。
 */

export const TOPICS = ["tasks", "members", "colony", "work", "sync", "meta"] as const;
export type Topic = (typeof TOPICS)[number];
export type Versions = Partial<Record<Topic, number>>;

/** 知らせの流れで届く中身（hello と change の両方）。 */
export interface FeedSnapshot {
  boot: string;
  db: string;
  versions: Versions;
}

/**
 * 前に知っていた番号と比べて、変わった種類を返す。
 * 初めての知らせ（previous が無い）は何も読み直さない（画面を開いたときに読んだばかり）。
 * サーバーを起動し直した（boot が違う）ときは番号が振り直されるので、全部読み直す。
 */
export function changedTopics(previous: FeedSnapshot | null, next: FeedSnapshot): Topic[] {
  if (!previous) return [];
  if (previous.boot !== next.boot) return [...TOPICS];
  return TOPICS.filter((topic) => (next.versions[topic] ?? 0) !== (previous.versions[topic] ?? 0));
}

/** 使っている DB が変わったか（別の PC で切り替えた）。変わったら画面ごと読み直す。 */
export function databaseChanged(previous: FeedSnapshot | null, next: FeedSnapshot): boolean {
  return Boolean(previous?.db && next.db && previous.db !== next.db);
}

/**
 * 種類ごとに読み直すデータ（queryKey の先頭）。
 * 開いていないタブのデータは「古い」印が付くだけで、そのタブを開いたときに1回だけ読む。
 */
export const TOPIC_QUERIES: Record<Topic, readonly string[]> = {
  tasks: [
    "tasks",
    "todayTasks",
    "progress",
    "rankings",
    "infeasibility",
    "reworkTasks",
    "colony-contributions",
    "colony-achievements",
  ],
  work: ["todaySummary", "members", "progress", "rankings", "colony-contributions", "colony-achievements"],
  members: ["members", "meta", "colony-org", "rankings", "colony-contributions", "colony-achievements"],
  meta: ["meta"],
  colony: ["colony-org", "colony-contributions", "colony-achievements"],
  sync: ["syncStatus", "iquavisConflicts"],
};

export function queriesForTopics(topics: Iterable<Topic>): string[] {
  const keys = new Set<string>();
  for (const topic of topics) for (const key of TOPIC_QUERIES[topic] ?? []) keys.add(key);
  return [...keys];
}

/**
 * 他人のタイマーの操作（"work"）は何百人いると頻繁に来る。業務時間の集計は急がないので、
 * 前に読み直してから WORK_THROTTLE_MS たつまでは待ってまとめる。自分の操作は画面がすぐ読み直す。
 */
export const WORK_THROTTLE_MS = 30_000;

/** 次に "work" を読み直してよいまでの待ち（0 ならすぐ）。 */
export function workDelay(lastRefreshAt: number | null, now: number, throttleMs = WORK_THROTTLE_MS): number {
  if (lastRefreshAt === null) return 0;
  return Math.max(0, lastRefreshAt + throttleMs - now);
}

function compareTasks(a: Task, b: Task): number {
  // サーバー（repository.list_tasks）と同じ並び: 期日 → 作成日時。同じなら今の並びのまま（安定ソート）。
  if (a.EndDate !== b.EndDate) return a.EndDate < b.EndDate ? -1 : 1;
  const ac = a.CreateDate ?? "";
  const bc = b.CreateDate ?? "";
  if (ac !== bc) return ac < bc ? -1 : 1;
  return 0;
}

/**
 * サーバーのタスク一覧の写し。差分を当てて、サーバーと同じ並びの配列を返す。
 *
 * 画面のキャッシュ（楽観更新で書き換わる）とは別に持つ。キャッシュへ差分を当てると、
 * 保存に失敗した楽観更新がサーバーの値で上書きされずに残ってしまう。
 */
export class TaskMirror {
  key: string | null = null;
  version = 0;
  rows = new Map<string, Task>();
  order: string[] = [];
  list: Task[] = [];
  /** 次の読み込みでサーバーに組み立て直させる（巣の外の「更新」ボタン。拾えなかった別のプロセスの書き込みも拾う）。 */
  forceNext = false;

  cursor(): { key: string; since: number } | null {
    return this.key ? { key: this.key, since: this.version } : null;
  }

  takeForce(): boolean {
    const force = this.forceNext;
    this.forceNext = false;
    return force;
  }

  apply(delta: TaskDelta): Task[] {
    // 先に出した読み込みの返事が、あとから出したものより遅れて届いたとき。同じ key の中で版は増えるだけなので、
    // 古い版を被せると新しい行が古い行に戻る。捨てる。
    if (this.key !== null && delta.key === this.key && delta.version < this.version) return this.list;
    this.key = delta.key;
    this.version = delta.version;
    if (delta.full) {
      this.rows = new Map(delta.tasks.map((task) => [task.Id, task]));
      this.order = delta.tasks.map((task) => task.Id);
      this.list = delta.tasks;
      return this.list;
    }
    if (delta.tasks.length === 0 && delta.deleted.length === 0) return this.list;

    const rows = new Map(this.rows);
    for (const id of delta.deleted) rows.delete(id);
    let needsSort = false;
    const added: string[] = [];
    for (const task of delta.tasks) {
      const before = rows.get(task.Id);
      if (!before) {
        added.push(task.Id);
        needsSort = true;
      } else if (before.EndDate !== task.EndDate || before.CreateDate !== task.CreateDate) {
        needsSort = true;
      }
      rows.set(task.Id, task);
    }
    const order = [...this.order.filter((id) => rows.has(id)), ...added.filter((id) => !this.rows.has(id))];
    let list = order.map((id) => rows.get(id) as Task);
    if (needsSort) list = [...list].sort(compareTasks);
    this.rows = rows;
    this.order = list.map((task) => task.Id);
    this.list = list;
    return list;
  }
}
