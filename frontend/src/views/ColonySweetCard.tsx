// 巣の外で、地面のお菓子・枠の横に出す吹き出し。
// 名前・見積・期日は吹き出しの中で直接書き換える。離れるか Enter で保存し、保存ボタンは置かない（2026-11-28 社長要望）。
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { Point } from "../colony/model";
import { canSplitAt, compareWbs, paceParts, paceText, sweetRules, type Pace, type SweetKind } from "../colony/liveModel";
import type { mountScene } from "../colony/scene";
import { formatDisplayText } from "../lib/displayText";
import { isTerminalTaskStatus } from "../lib/taskStatus";
import type { Task } from "../types";

export type SceneApi = ReturnType<typeof mountScene>;

const clampNumber = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const hoursOf = (minutes: number) => String(Math.round((minutes / 60) * 100) / 100);

/**
 * 地面の点の横に出す吹き出し。地図を動かしたり寄ったりしても、その点についていく。
 * minZoom より引いて見ているときは隠す（寄ったときに出てくる吹き出し）。
 */
export function GroundBubble({
  scene,
  at,
  atLeft,
  minZoom = 0,
  className,
  onSubmit,
  children,
}: {
  scene: SceneApi | undefined;
  /** 吹き出しを右に出すときの基準点。 */
  at: Point;
  /** 左に出すときの基準点。無ければ at。 */
  atLeft?: Point;
  minZoom?: number;
  className: string;
  onSubmit?: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  // 最初に出したときだけ入力欄へ。引いて隠れたあと寄り直したときに、書きかけでない欄を選び直さない。
  const focusedOnce = useRef(false);
  useEffect(() => {
    if (!scene) return;
    return scene.track((project, zoom) => {
      const el = ref.current;
      const parent = el?.parentElement;
      if (!el || !parent) return;
      if (zoom < minZoom) {
        // 入力の途中なら消さない（書いている最中に引いても、書き終えられるように）。
        if (!el.contains(document.activeElement)) el.style.visibility = "hidden";
        return;
      }
      const s = project(at);
      const W = parent.clientWidth,
        H = parent.clientHeight,
        w = el.offsetWidth,
        h = el.offsetHeight;
      // 基準点は対象の縁。そこから少しだけ離す。
      const reach = 18 + 12 * Math.min(2, zoom);
      // 右に収まらなければ左へ。左へ出すときは左の基準点（エリアなら左の辺）から出し、対象に重ならないようにする。
      const leftAnchor = atLeft ? project(atLeft) : s;
      const right = s.x + reach + w <= W - 8 || leftAnchor.x - reach - w < 8;
      const side = right ? s : leftAnchor;
      const left = clampNumber(right ? side.x + reach : side.x - reach - w, 8, Math.max(8, W - w - 8));
      // 画面下の手持ちに重ならないようにする。
      const top = clampNumber(side.y - h / 2, 8, Math.max(8, H - h - 96));
      el.style.transform = `translate(${left.toFixed(1)}px, ${top.toFixed(1)}px)`;
      if (el.style.visibility !== "visible") {
        el.style.visibility = "visible";
        // 隠れている間は autoFocus が効かないので、出したときに印のついた入力欄へ。
        const first = focusedOnce.current ? null : el.querySelector<HTMLInputElement>("input[data-autofocus]");
        focusedOnce.current = true;
        if (first) {
          first.focus({ preventScroll: true });
          first.select();
        }
      }
      el.dataset.side = right ? "right" : "left";
      el.style.setProperty("--tail", `${clampNumber(side.y - top, 18, h - 18).toFixed(1)}px`);
    });
  }, [scene, at.x, at.y, atLeft?.x, atLeft?.y, minZoom]);
  return (
    <form
      ref={ref}
      className={"ground-bubble " + className}
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit?.();
      }}
    >
      {children}
    </form>
  );
}

/**
 * 吹き出しの中で直接書き換える欄。離れるか Enter で保存、Esc で元に戻す。
 * 保存の返事を待つ間も、書いた値のまま見せる（親から新しい値が届いたら合わせる）。
 */
function InlineField({
  value,
  onSave,
  type = "text",
  disabled,
  className,
  autoFocus,
  ariaLabel,
  placeholder,
}: {
  value: string;
  onSave: (next: string) => void;
  type?: "text" | "number" | "date";
  disabled?: boolean;
  className?: string;
  autoFocus?: boolean;
  ariaLabel: string;
  placeholder?: string;
}) {
  const [draft, setDraft] = useState(value);
  const editing = useRef(false);
  const cancelled = useRef(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!editing.current) setDraft(value);
  }, [value]);
  useEffect(() => {
    // 割ったばかりのかけらは、すぐ名前を書けるようにする。
    if (autoFocus && ref.current && ref.current.offsetParent) {
      ref.current.focus({ preventScroll: true });
      ref.current.select();
    }
  }, [autoFocus]);
  const commit = () => {
    editing.current = false;
    if (cancelled.current) {
      cancelled.current = false;
      setDraft(value);
      return;
    }
    const next = draft.trim();
    if (!next || next === value) {
      setDraft(value);
      return;
    }
    onSave(next);
  };
  return (
    <input
      ref={ref}
      className={"inline-field " + (className ?? "")}
      type={type}
      value={draft}
      min={type === "number" ? 0 : undefined}
      step={type === "number" ? 0.5 : undefined}
      disabled={disabled}
      aria-label={ariaLabel}
      placeholder={placeholder}
      data-autofocus={autoFocus ? "" : undefined}
      onFocus={() => {
        editing.current = true;
      }}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          e.currentTarget.blur();
        } else if (e.key === "Escape") {
          // 地図の Esc（吹き出しを閉じる）より先に、書きかけを元に戻す。
          e.stopPropagation();
          cancelled.current = true;
          e.currentTarget.blur();
        }
      }}
    />
  );
}

interface CardActions {
  canEdit: (task: Task) => boolean;
  onRename: (id: string, name: string) => void;
  onEstimate: (id: string, minutes: number) => void;
  onDue: (id: string, date: string) => void;
  onSplit: (task: Task) => void;
  onComplete: (id: string) => void;
  onReopen: (id: string) => void;
}

function saveHours(task: Task, text: string, onEstimate: CardActions["onEstimate"]) {
  const hours = Number(text);
  if (!Number.isFinite(hours) || hours < 0) return;
  const minutes = Math.round(hours * 60);
  if (minutes !== task.AssignedManHour) onEstimate(task.Id, minutes);
}

function PieceRow({
  task,
  depth,
  kind,
  byParent,
  focusId,
  actions,
  busy,
}: {
  task: Task;
  depth: number;
  kind: SweetKind;
  byParent: Map<string, Task[]>;
  focusId: string | null;
  actions: CardActions;
  busy: boolean;
}) {
  const kids = byParent.get(task.Id) ?? [];
  const done = isTerminalTaskStatus(task.Status);
  const leaf = !kids.length;
  const allowed = actions.canEdit(task);
  const editable = allowed && !done;
  const state = done ? "done" : task.Status === "DuringStart" ? "active" : "open";
  return (
    <li className={"piece piece-" + state}>
      <div className="piece-row">
        <button
          type="button"
          className="piece-state"
          disabled={!allowed || !leaf || busy}
          title={
            !leaf
              ? "割ったかけらを全部運ぶと、このかけらも運び終わります"
              : done
                ? "運んだのを取り消す（完了を解除）"
                : "運び終えた（完了）"
          }
          aria-label={done ? "完了を解除" : "完了にする"}
          onClick={() => (done ? actions.onReopen(task.Id) : actions.onComplete(task.Id))}
        >
          {done ? "✓" : ""}
        </button>
        <InlineField
          className="piece-name"
          value={formatDisplayText(task.Name)}
          disabled={!editable}
          autoFocus={focusId === task.Id}
          ariaLabel="かけらの名前"
          onSave={(name) => actions.onRename(task.Id, name)}
        />
        <InlineField
          className="piece-mh"
          type="number"
          value={hoursOf(task.AssignedManHour)}
          disabled={!editable}
          ariaLabel="かけらの見積MH"
          onSave={(text) => saveHours(task, text, actions.onEstimate)}
        />
        <span className="unit">MH</span>
        {editable && canSplitAt(kind, depth) ? (
          <button
            type="button"
            className="piece-split"
            disabled={busy}
            title="このかけらを、さらに割る"
            onClick={() => actions.onSplit(task)}
          >
            割る
          </button>
        ) : (
          <span className="piece-split-space" />
        )}
      </div>
      {kids.length > 0 && (
        <ul>
          {kids.map((kid) => (
            <PieceRow
              key={kid.Id}
              task={kid}
              depth={depth + 1}
              kind={kind}
              byParent={byParent}
              focusId={focusId}
              actions={actions}
              busy={busy}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * 選んだお菓子の吹き出し。名前・見積・期日を直接書き換え、「割る」で子タスク（かけら）を作って名前をつける。
 * 末端のかけらは ○ を押すと運び終わり（完了）、お菓子のその部分が欠けていく。
 */
export function SweetCard({
  scene,
  at,
  radius,
  root,
  tasks,
  kind,
  busy,
  focusName,
  pace,
  actions,
  onFinish,
  onDetail,
}: {
  scene: SceneApi | undefined;
  at: Point;
  /** お菓子の半径。吹き出しをお菓子に重ねないよう、その外側に出す。 */
  radius: number;
  root: Task;
  tasks: Task[];
  kind: SweetKind;
  busy: boolean;
  /** 落としたばかり。仮の名前を選んだ状態で出し、そのまま書き換えられるようにする。 */
  focusName: boolean;
  /** 実際と予定の進み具合。円グラフで出す。 */
  pace?: Pace;
  actions: CardActions;
  /** 割っていないお菓子を丸ごと運び終える（完了）。 */
  onFinish: () => void;
  onDetail: () => void;
}) {
  const byParent = useMemo(() => {
    const map = new Map<string, Task[]>();
    for (const task of tasks) {
      if (!task.ParentTaskId || task.IQuavisSyncExcluded) continue;
      map.set(task.ParentTaskId, [...(map.get(task.ParentTaskId) ?? []), task]);
    }
    for (const list of map.values()) list.sort(compareWbs);
    return map;
  }, [tasks]);
  // 「割る」を押したら、新しくできたかけらの名前欄へすぐ移る。
  const [waiting, setWaiting] = useState<{ parent: string; before: Set<string> } | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  useEffect(() => {
    if (!waiting) return;
    const fresh = (byParent.get(waiting.parent) ?? []).filter((t) => !waiting.before.has(t.Id));
    if (fresh.length) {
      setFocusId(fresh[0].Id);
      setWaiting(null);
    }
  }, [byParent, waiting]);
  const split = (task: Task) => {
    setWaiting({ parent: task.Id, before: new Set((byParent.get(task.Id) ?? []).map((t) => t.Id)) });
    actions.onSplit(task);
  };
  const cardActions = { ...actions, onSplit: split };
  const kids = byParent.get(root.Id) ?? [];
  const leaves: Task[] = [];
  const collect = (task: Task, guard = 0) => {
    const below = byParent.get(task.Id) ?? [];
    if (!below.length || guard > 8) leaves.push(task);
    else for (const kid of below) collect(kid, guard + 1);
  };
  collect(root);
  const left = leaves.filter((t) => !isTerminalTaskStatus(t.Status)).length;
  const done = isTerminalTaskStatus(root.Status);
  const editable = actions.canEdit(root) && !done;
  return (
    <GroundBubble
      scene={scene}
      at={{ x: at.x + radius, y: at.y - 12 }}
      atLeft={{ x: at.x - radius, y: at.y - 12 }}
      minZoom={1}
      className="sweet-card"
    >
      <div className="card-head">
        <small>{sweetRules[kind].label}</small>
        <InlineField
          className="card-name"
          value={formatDisplayText(root.Name)}
          disabled={!editable}
          autoFocus={focusName}
          ariaLabel="お菓子（仕事）の名前"
          onSave={(name) => actions.onRename(root.Id, name)}
        />
      </div>
      <div className="card-meta">
        <label>
          見積
          <InlineField
            className="card-mh"
            type="number"
            value={hoursOf(root.AssignedManHour)}
            disabled={!editable}
            ariaLabel="見積MH"
            onSave={(text) => saveHours(root, text, actions.onEstimate)}
          />
          MH
        </label>
        <label>
          期日
          <InlineField
            className="card-due"
            type="date"
            value={root.EndDate}
            disabled={!editable}
            ariaLabel="期日"
            onSave={(date) => actions.onDue(root.Id, date)}
          />
        </label>
      </div>
      {pace && <PaceRow pace={pace} />}
      <div className="card-pieces-head">
        <span>
          {kids.length ? (
            <>
              かけら 残り <b>{left}</b> / {leaves.length}
            </>
          ) : kind === "crumb" ? (
            "かけら（これ以上は割らない仕事）"
          ) : (
            "まだ割っていません"
          )}
        </span>
        {editable && canSplitAt(kind, 0) && (
          <button
            type="button"
            className="piece-split"
            disabled={busy}
            title={kids.length ? "もう1つ割る" : "2つに割る"}
            onClick={() => split(root)}
          >
            {kids.length ? "もう1つ割る" : "割る"}
          </button>
        )}
      </div>
      {kids.length > 0 && (
        <ul className="pieces">
          {kids.map((kid) => (
            <PieceRow
              key={kid.Id}
              task={kid}
              depth={1}
              kind={kind}
              byParent={byParent}
              focusId={focusId}
              actions={cardActions}
              busy={busy}
            />
          ))}
        </ul>
      )}
      <div className="card-actions">
        {editable && !kids.length && (
          <button type="button" className="primary" disabled={busy} onClick={onFinish}>
            完了して巣へ届ける
          </button>
        )}
        <button type="button" className="tool-btn" onClick={onDetail}>
          詳細
        </button>
      </div>
    </GroundBubble>
  );
}

/** 予定と実際の円グラフ。緑 = 予定どおり進んだ分、青 = 予定より先、赤 = 予定に足りない、薄い色 = これから。 */
export function PacePie({ pace, size = 30 }: { pace: Pace; size?: number }) {
  const parts = paceParts(pace);
  const a = parts.done * 3.6;
  const b = (parts.done + parts.ahead + parts.behind) * 3.6;
  const style = {
    width: size,
    height: size,
    "--pace-a": `${a}deg`,
    "--pace-b": `${b}deg`,
    "--pace-mid": parts.ahead > 0 ? "var(--pace-ahead)" : "var(--pace-behind)",
  } as CSSProperties;
  return <span className="pace-pie" style={style} aria-hidden="true" />;
}

function PaceRow({ pace }: { pace: Pace }) {
  const diff = Math.round(pace.actual) - Math.round(pace.planned);
  return (
    <div
      className={"card-pace" + (diff < 0 ? " behind" : diff > 0 ? " ahead" : "")}
      title="予定は、今日の終わりまでに進んでいるはずの量（着手日〜期日の稼働日で数える）"
    >
      <PacePie pace={pace} />
      <span>
        <b>{paceText(pace)}</b>
        <small>
          実際 {Math.round(pace.actual)}% · 予定 {Math.round(pace.planned)}%
        </small>
      </span>
    </div>
  );
}
