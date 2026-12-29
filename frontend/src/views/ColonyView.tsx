import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent as ReactPointerEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, api } from "../api/client";
import { Icon } from "../colony/Icon";
import { candy } from "../colony/art";
import { areaProblem, clampInto, erasedMessage } from "../colony/groundEdit";
import {
  buildProjectColony,
  colonyCanEdit,
  draftFood,
  kindBySize,
  planSplit,
  sweetEdgeGap,
  sweetSize,
  type SweetKind,
} from "../colony/liveModel";
import { drawSweetIcon } from "../colony/sweetArt";
import {
  ANT_REFUSAL,
  antMoveText,
  canMoveAnt,
  crewIndex,
  planAntMove,
  rosterAnts,
  type AntMove,
  type CrewContext,
} from "../colony/crewRules";
import { deleteRefusal, subtreeOf } from "../colony/sweetDelete";
import {
  NOTHING_TO_UNDO,
  areaUndoMessage,
  clearOf,
  frozenAreas,
  isUndoKey,
  pushAreaUndo,
  remapAreaUndo,
  type AreaUndo,
} from "../colony/areaUndo";
import { nest, positionAt } from "../colony/model";
import type { Box, Kind, Mark, Point, WorldEvent } from "../colony/model";
import { ROOT_ROOM, NURSERY_ROOM, STORAGE_ROOM, canDigBelow, canEditRoom, layoutNest, roleLabel, sweetSizeLabel } from "../colony/nestModel";
import { mountNest, type NestLevel, type NestSceneState } from "../colony/nestScene";
import { nestScores, periodOptions } from "../colony/achievementView";
import { mountScene, type AntTarget, type SceneState } from "../colony/scene";
import { formatDisplayText } from "../lib/displayText";
import { isTerminalTaskStatus } from "../lib/taskStatus";
import type {
  ActiveTimer,
  ColonyKeep,
  ColonyMetric,
  ColonyPlacement,
  ColonyRole,
  MemberView,
  Project,
  Task,
  User,
} from "../types";
import { AntCard, MembersCard, NestBoard, RoomCard, StoreCard, lastOf } from "./ColonyNestCards";
import { GroundBubble, SweetCard, type SceneApi } from "./ColonySweetCard";
import "../colony/style.css";
import "../colony/nest.css";

export interface ColonyTaskDraft {
  name: string;
  assignee: string;
  parentId: string | null;
  minutes: number;
  due: string;
  memo: string;
}

interface Props {
  tasks: Task[];
  users: User[];
  members: MemberView[];
  project: Project | undefined;
  /** 休日（YYYY-MM-DD）。巣の外の「予定ではここまで進んでいるはず」を稼働日で数える。 */
  holidays?: string[];
  user: User | undefined;
  timer: ActiveTimer | null;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  onOpenDetail: (id: string) => void;
  onOpenSplit: (id: string) => void;
  onOpenToday: (id: string) => Promise<boolean>;
  onComplete: (id: string) => Promise<boolean>;
  onReopen: (id: string) => Promise<boolean>;
  onSaveMemo: (id: string, memo: string) => Promise<boolean>;
  onSaveEstimate: (id: string, minutes: number) => Promise<boolean>;
  onSaveDue: (id: string, date: string) => Promise<boolean>;
  onRename: (id: string, name: string) => Promise<boolean>;
  onCreate: (draft: ColonyTaskDraft) => Promise<boolean>;
  onRefresh: () => void;
}

const statusName: Record<string, string> = {
  Completion: "完了",
  Abort: "中止",
  NotStart: "未着手",
  DuringStart: "進行中",
};
// 手持ちのお菓子（Tasks.ColonySize の順）。既定の見積は倍々で 1 / 2 / 4 / 8 / 16MH、その上は
// 40MH（1週間）・80MH（2週間）・160MH（1か月）（2026-12-10 社長要望）。置いてから吹き出しで直せる。
const sizeKinds: Kind[] = kindBySize;
const sizeMinutes = [60, 120, 240, 480, 960, 2400, 4800, 9600];
const sizeSpan = ["", "", "", "", "", "1週間", "2週間", "1か月"];
/** 置いたときの期日（今日から何日後）。大きなお菓子ほど先にする。 */
const sizeDueDays = [7, 7, 21, 21, 21, 28, 42, 60];
const sizeNeed: ColonyRole[] = ["member", "chief", "manager", "president", "president", "president", "president", "president"];
/** 手持ちの欄に書く短い名前（欄の幅に収まるように。正式な名前は sweetSizeLabel）。 */
const slotName = ["かけら", "角砂糖", "キャンディー", "板チョコ", "ロールケーキ", "ホールケーキ", "スイカ", "お菓子の家"];
/** 手持ちの欄に一度に見せる数。残りは左右に送る（欄の幅は4つ分のまま）。 */
const TRAY_SHOWN = 4;

function dateAfter(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

const iconScale: Partial<Record<Kind, number>> = {
  crumb: 1.25,
  sugar: 0.95,
  bonbon: 0.42,
  chocolate: 0.3,
  cookie: 0.4,
  lollipop: 0.3,
};
/** 大きなお菓子の欄の絵。scale は欄の幅に収まる倍率、center は絵の真ん中（地面の座標）。 */
const bigIcon: Partial<Record<Kind, { scale: number; center: Point }>> = {
  rollcake: { scale: 0.215, center: { x: -2, y: -18 } },
  wholecake: { scale: 0.2, center: { x: 0, y: -6 } },
  watermelon: { scale: 0.19, center: { x: 0, y: -20 } },
  candyhouse: { scale: 0.205, center: { x: 2, y: -24 } },
};

function SweetIcon({ kind, size = 46 }: { kind: Kind; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const c = canvas.getContext("2d")!;
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    c.clearRect(0, 0, size, size);
    const big = bigIcon[kind];
    if (big) {
      // 板チョコより大きいお菓子は地面と同じ絵を縮めて、絵の真ん中を欄の真ん中に置く。
      c.translate(size / 2, size * 0.55);
      c.scale((big.scale * size) / 46, (big.scale * size) / 46);
      c.translate(-big.center.x, -big.center.y);
      drawSweetIcon(c, kind as SweetKind);
      return;
    }
    const scale = iconScale[kind] ?? 0.4;
    c.translate(size / 2, size * 0.66);
    c.scale((scale * size) / 46, (scale * size) / 46);
    candy(c, kind, 0, true);
  }, [kind, size]);
  return <canvas ref={ref} style={{ width: size, height: size }} aria-hidden="true" />;
}

type NestPanel = { kind: "ant"; id: string } | { kind: "room"; id: string } | { kind: "members" } | null;
type Overlay =
  | { kind: "chalk"; world: Point; screen: Point }
  | { kind: "erase"; policy: string; screen: Point }
  | { kind: "dig"; parent: string }
  /** お菓子を消す前の「消しますか？」。pieces = 一緒に消えるかけらの数。 */
  | { kind: "delete"; task: string; label: string; pieces: number; screen: Point }
  /** 着手・実績のあるお菓子へアリを落としたときの「実績ごと付け替えますか？」（2026-12-16 社長要望）。 */
  | { kind: "takeover"; move: AntMove; question: string; screen: Point }
  | null;
/** 落としたばかりのお菓子。保存が返ってきて実物が地図に出るまで、落とした場所にそのまま描く。 */
interface DraftSweet {
  id: string;
  area: string;
  size: number;
  point: Point;
  /** 保存できたタスク。実物が地図に出たら下書きを消す。 */
  savedId?: string;
}
/** 地面に引いたばかりのエリアの枠。名前を入れて保存するまで、その場に描く。 */
interface DraftArea {
  box: Box;
  savedId?: string;
}
const draftAreaId = "draft-area";
const spotOf = (box: Box): ColonyPlacement => ({ X: box.x, Y: box.y, W: box.w, H: box.h });
const pointSpot = (p: Point): ColonyPlacement => ({ X: p.x, Y: p.y, W: null, H: null });

/** 役職の高い順。巣のまわりのアリは社長から順に、巣の正面から並ぶ。 */
const roleOrder: ColonyRole[] = ["president", "manager", "chief", "member"];

export function ColonyView(props: Props) {
  const { users, members, project, user, timer, selectedId } = props;
  /**
   * 采配の結果を、保存の返事を待たずに描く分（タスクID → 新しい担当者）。
   * 再取得したタスクが同じ担当になったら外す（CLAUDE.md 5.7.1: 保存中の変更を再取得で消さない）。
   */
  const [crewOverlay, setCrewOverlay] = useState<Record<string, string>>({});
  const tasks = useMemo(() => {
    if (!Object.keys(crewOverlay).length) return props.tasks;
    const names = new Map(users.map((u) => [u.Id, u.Name]));
    return props.tasks.map((task) => {
      const who = crewOverlay[task.Id];
      return who && who !== task.AssigneeUserId ? { ...task, AssigneeUserId: who, AssigneeName: names.get(who) ?? task.AssigneeName } : task;
    });
  }, [props.tasks, crewOverlay, users]);
  useEffect(() => {
    setCrewOverlay((current) => {
      const ids = Object.keys(current);
      if (!ids.length) return current;
      const byId = new Map(props.tasks.map((task) => [task.Id, task]));
      const next = { ...current };
      for (const id of ids) {
        const task = byId.get(id);
        if (!task || task.AssigneeUserId === current[id]) delete next[id];
      }
      return Object.keys(next).length === ids.length ? current : next;
    });
  }, [props.tasks]);
  const queryClient = useQueryClient();
  const [showClosed, setShowClosed] = useState(false);
  const [panel, setPanel] = useState<"list" | "task" | null>(selectedId ? "task" : null);
  const [search, setSearch] = useState("");
  const [zoom, setZoom] = useState(100);
  const [pending, setPending] = useState(false);
  const [delivery, setDelivery] = useState<WorldEvent | null>(null);
  const [mode, setMode] = useState<"outside" | "diving" | "inside" | "surfacing">("outside");
  const [focusRoom, setFocusRoom] = useState<string | null>(null);
  const [nestPanel, setNestPanel] = useState<NestPanel>(null);
  const [tool, setTool] = useState<"chalk" | "eraser" | "area" | "dig" | null>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  /** 保存を待っている置き場所。返事を待たずに、置いた・動かした場所へすぐ描く。 */
  const [localSpots, setLocalSpots] = useState<Record<string, ColonyPlacement>>({});
  const [draft, setDraft] = useState<DraftSweet | null>(null);
  const [draftArea, setDraftArea] = useState<DraftArea | null>(null);
  /** エリア編集で選んでいるエリア（Delete で消す対象）。枠をつかむと選ばれ、空いた地面をクリックすると外れる。 */
  const [editingArea, setEditingArea] = useState<string | null>(null);
  /** エリア編集の「元に戻す」（Ctrl+Z / 元に戻すボタン）。新しいものが最後。 */
  const [areaUndo, setAreaUndo] = useState<AreaUndo[]>([]);
  /** 落としたばかりのお菓子。吹き出しで仮の名前を選んだ状態にし、そのまま書き換えられるようにする。 */
  const [justDropped, setJustDropped] = useState<string | null>(null);
  const selectRef = useRef(props.onSelect);
  selectRef.current = props.onSelect;
  const [carry, setCarry] = useState<{ size: number; x: number; y: number } | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  /** 手持ちの欄（横に送れる）。端まで送ったら、その側の矢印を消す。 */
  const tray = useRef<HTMLDivElement>(null);
  const [trayEdge, setTrayEdge] = useState({ left: false, right: true });
  function trayCheck() {
    const el = tray.current;
    if (!el) return;
    const left = el.scrollLeft > 2,
      right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setTrayEdge((now) => (now.left === left && now.right === right ? now : { left, right }));
  }
  /** 欄1つ分の幅（すき間込み）。スマホでは欄が小さい。 */
  function trayUnit(el: HTMLElement) {
    const first = el.firstElementChild as HTMLElement | null;
    return (first?.offsetWidth ?? 62) + (parseFloat(getComputedStyle(el).columnGap) || 6);
  }
  function trayStep(direction: number) {
    const el = tray.current;
    if (el) el.scrollBy({ left: direction * 2 * trayUnit(el), behavior: "smooth" });
  }
  const canvas = useRef<HTMLCanvasElement>(null);
  const nestCanvas = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof mountScene>>();
  const nestScene = useRef<ReturnType<typeof mountNest>>();
  const visibleTasks = useMemo(() => tasks.filter((task) => !task.IQuavisSyncExcluded), [tasks]);
  const selected = visibleTasks.find((task) => task.Id === selectedId);
  const actor = user?.Id ?? "";
  const orgQuery = useQuery({
    queryKey: ["colony-org", actor],
    queryFn: () => api.colonyOrg(actor),
    enabled: !!actor,
  });
  const org = orgQuery.data;
  const month = thisMonth();
  const contributionsQuery = useQuery({
    queryKey: ["colony-contributions", actor, month],
    queryFn: () => api.colonyContributions(actor, month),
    enabled: !!actor && mode !== "outside",
  });
  const contributions = contributionsQuery.data;
  // 巣の中の成果（ランキングと同じ4つの数字）。順位表で選んだ数字と期間で、部屋の札・アリの札・カードを揃える。
  const [metric, setMetric] = useState<ColonyMetric>("OutputVolume");
  const [period, setPeriod] = useState(1);
  const [nestView, setNestView] = useState<{ level: NestLevel; room: string | null }>({ level: "team", room: null });
  const achievementsQuery = useQuery({
    queryKey: ["colony-achievements", actor, month, period],
    queryFn: () => api.colonyAchievements(actor, month, period),
    enabled: !!actor && mode !== "outside",
  });
  const achievements = achievementsQuery.data;
  const scores = useMemo(() => (achievements ? nestScores(achievements, metric) : null), [achievements, metric]);
  const periodLabel = periodOptions.find((o) => o.value === period)?.label ?? "今月";
  const placements = useMemo(() => ({ ...(org?.Placements ?? {}), ...localSpots }), [org, localSpots]);
  // 置き場所が届く前に描くと、いったん自動の並びで出てから置いた場所へ跳ぶ。最初の1回は待つ。
  const placementsReady = !orgQuery.isLoading;
  const today = dateAfter(0);
  const schedule = useMemo(
    () => (props.holidays ? { today, holidays: props.holidays } : undefined),
    [today, props.holidays],
  );
  const model = useMemo(
    () =>
      buildProjectColony(placementsReady ? tasks : [], users, members, actor, timer, showClosed, placements, schedule),
    [placementsReady, tasks, users, members, actor, timer, showClosed, placements, schedule],
  );
  const { world, positions, parentIds, foodOf } = model;
  const draftShown = draft && !(draft.savedId && foodOf.has(draft.savedId));
  const draftAreaShown = draftArea && !(draftArea.savedId && model.areas.some((a) => a.id === draftArea.savedId));
  const displayWorld = useMemo(() => {
    let foods = delivery ? world.foods.filter((f) => f.id !== delivery.id) : world.foods;
    if (draft && draftShown) foods = [...foods, draftFood(draft.id, draft.size, draft.point, "")];
    let marks = world.marks;
    if (draftArea && draftAreaShown) {
      const { x, y, w, h } = draftArea.box;
      const mark: Mark = {
        id: draftAreaId,
        team: draftAreaId,
        name: "新しいエリア",
        color: "#2f7d6f",
        rounded: true,
        points: [
          { x, y },
          { x: x + w / 2, y: y - 16 },
          { x: x + w, y },
          { x: x + w + 16, y: y + h / 2 },
          { x: x + w, y: y + h },
          { x: x + w / 2, y: y + h + 16 },
          { x, y: y + h },
          { x: x - 16, y: y + h / 2 },
        ],
      };
      marks = [...marks, mark];
    }
    return { ...world, foods, marks, events: delivery ? [delivery] : [] };
  }, [world, delivery, draft, draftShown, draftArea, draftAreaShown]);
  // 保存した下書きの実物が地図に出たら、下書きを消してそのお菓子を選ぶ（置いた場所から途切れずに続く）。
  useEffect(() => {
    if (draft?.savedId && foodOf.has(draft.savedId)) {
      const id = draft.savedId;
      setDraft(null);
      setJustDropped(id);
      props.onSelect(id);
    }
  }, [draft, foodOf]);
  useEffect(() => {
    if (draftArea?.savedId && model.areas.some((a) => a.id === draftArea.savedId)) setDraftArea(null);
  }, [draftArea, model.areas]);
  const activeUsers = useMemo(() => users.filter((u) => u.IsActive), [users]);
  const emblems = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const team of org?.Teams ?? []) for (const id of team.MemberIds) map.set(id, [...(map.get(id) ?? []), team.Emblem]);
    return map;
  }, [org]);
  const roles = org?.Roles;
  // 在籍者全員を巣の入口のまわりに（役職の高い順、同じ役職は一覧の順）。担当中の人も、ここからつかめる。
  const roster = useMemo(() => {
    const rank = (id: string) => {
      const index = roleOrder.indexOf(roles?.[id] ?? "member");
      return index < 0 ? roleOrder.length : index;
    };
    const ordered = activeUsers.map((u, i) => ({ id: u.Id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i);
    return rosterAnts(
      ordered.map((o) => o.id),
      world.project?.crew ?? [],
    );
  }, [activeUsers, roles, world]);
  /** 采配の判断に使う親子表。ドラッグのたびに作り直さないよう、タスクが変わったときだけ作る。 */
  const crew = useMemo(() => crewIndex(tasks), [tasks]);
  const viewerRole: ColonyRole = org?.ViewerRole ?? (user?.IsTopManager ? "president" : "member");
  const permissions = org?.Permissions;
  const layout = useMemo(
    () =>
      layoutNest(
        org?.Teams ?? [],
        activeUsers.map((u) => u.Id),
        activeUsers.filter((u) => org?.Roles[u.Id] === "president").map((u) => u.Id),
      ),
    [org, activeUsers],
  );
  const nestState = useMemo<NestSceneState>(() => {
    const roomOutput = new Map<string, number>();
    for (const team of contributions?.Teams ?? []) roomOutput.set(team.TeamId, lastOf(team.Months)?.OutputMinutes ?? 0);
    return {
      layout,
      ants: activeUsers.map((u) => ({ id: u.Id, name: u.Name, role: org?.Roles[u.Id] ?? "member" })),
      viewer: actor,
      focus: focusRoom,
      selected: nestPanel?.kind === "ant" ? nestPanel.id : null,
      accept:
        tool === "dig" && permissions
          ? new Set(layout.rooms.filter((r) => canDigBelow(permissions, r.id)).map((r) => r.id))
          : null,
      roomOutput,
      companyOutput: (contributions?.Company ?? []).reduce((s, m) => s + m.OutputMinutes, 0),
      teachingMinutes: lastOf(contributions?.Company)?.TeachingMinutes ?? 0,
      scores,
    };
  }, [layout, activeUsers, org, actor, focusRoom, nestPanel, tool, permissions, contributions, scores]);
  const nestStateRef = useRef(nestState);
  nestStateRef.current = nestState;
  const groundTool = tool === "chalk" || tool === "eraser" || tool === "area" ? tool : null;
  // 選んだお菓子には、書き換えられる吹き出し（SweetCard）を出す。一覧から末端を選んだときは、それを含むお菓子。
  const cardFood =
    mode === "outside" && !panel && !groundTool && selectedId
      ? world.foods.find((f) => f.id === (foodOf.get(selectedId) ?? selectedId))
      : undefined;
  const cardRoot = cardFood ? tasks.find((t) => t.Id === cardFood.id) : undefined;
  const sceneState = useRef<SceneState>({
    world: displayWorld,
    selected: selectedId,
    actor,
    tool: groundTool,
    roles,
    emblems,
    policies: org?.Policies,
    roster,
  });
  sceneState.current = {
    ...sceneState.current,
    selected: selectedId,
    actor,
    world: displayWorld,
    tool: groundTool,
    roles,
    emblems,
    policies: org?.Policies,
    roster,
    // 書き換えられる吹き出しを出している間は、お菓子の読むだけの吹き出しを重ねない。
    hideFoodNotes: !!cardRoot,
    editingArea: tool === "area" ? editingArea : null,
  };
  const handlers = useRef<{
    pick: (p: Point, id: string | null) => void;
    enterNest: () => void;
    antRefusal: (owner: string, from: string | null) => string | null;
    antTargets: (owner: string, from: string | null) => Map<string, AntTarget>;
    dropAnt: (owner: string, from: string | null, to: string | null) => void;
    nestRoom: (id: string | null) => void;
    nestAnt: (id: string) => void;
    nestDrop: (antId: string, from: string | null, to: string | null) => void;
    nestCanDrop: (antId: string, room: string) => boolean;
    exitNest: () => void;
    canDragSweet: (id: string) => boolean;
    moveSweet: (id: string, to: Point) => void;
    chalkLine: (points: Point[], size: number) => void;
    erasePolicies: (ids: string[]) => void;
    canEditAreas: () => boolean;
    drawArea: (box: Box) => void;
    editArea: (id: string, box: Box, delta: Point | null) => void;
    pickArea: (id: string | null) => void;
    askDelete: (id: string) => void;
  }>();

  function say(text: string, error = false) {
    setToast({ text, error });
  }
  useEffect(() => {
    if (!toast) return;
    // アリを動かしたときの「…から外しました。仕事は…に戻ります」は長いので、読み切れるだけ出しておく。
    const timeout = window.setTimeout(() => setToast(null), toast.error ? 5200 : toast.text.length > 24 ? 4200 : 2600);
    return () => window.clearTimeout(timeout);
  }, [toast]);
  /** 自動で並んでいたものを、いま見えている位置で固める分（置いた・動かしたもの以外が跳ねないように）。 */
  function keepFor(areaId: string | null, except: Set<string> = new Set()): ColonyKeep {
    const area = areaId ? model.areas.find((a) => a.id === areaId) : undefined;
    return {
      areas: frozenAreas(model.areas, except),
      sweets: (area?.sweets ?? [])
        .filter((s) => !s.done && !except.has(s.id))
        .map((s) => ({ task_id: s.id, x: s.x, y: s.y })),
    };
  }
  function keepSpots(keep: ColonyKeep): Record<string, ColonyPlacement> {
    const spots: Record<string, ColonyPlacement> = {};
    for (const a of keep.areas) spots[a.task_id] = spotOf(a);
    for (const s of keep.sweets) if (!placements[s.task_id]) spots[s.task_id] = pointSpot(s);
    return spots;
  }
  /**
   * 置き場所の保存。返事を待たずに新しい場所へ描き（置いた感を途切れさせない）、
   * 通らなければ元の場所へ戻して理由を出す。
   */
  async function saveLayout(spots: Record<string, ColonyPlacement>, run: () => Promise<unknown>, done = "") {
    setLocalSpots((current) => ({ ...current, ...spots }));
    let ok = false;
    try {
      await run();
      ok = true;
      if (done) say(done);
      await queryClient.invalidateQueries({ queryKey: ["colony-org"] });
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
    } finally {
      // 後から別の操作で置き直した分は残す。
      setLocalSpots((current) => {
        const next = { ...current };
        for (const id of Object.keys(spots)) if (next[id] === spots[id]) delete next[id];
        return next;
      });
    }
    return ok;
  }
  /**
   * 手持ちのお菓子を落とした。何も聞かずにその場へ置き（仮の名前・大きさなりの見積と期日）、
   * 寄っていった吹き出しで名前などを直接書き換えてもらう（2026-11-28 社長要望: OK や保存はいらない）。
   */
  async function dropNow(area: string, size: number, point: Point) {
    const current: DraftSweet = { id: "draft-" + Date.now(), area, size, point };
    setDraft(current);
    const keep = keepFor(area);
    let savedId = "";
    const ok = await saveLayout(keepSpots(keep), async () => {
      const result = await api.colonyDropSweet({
        user_id: actor,
        area_task_id: area,
        name: `新しい${sweetSizeLabel[size]}`,
        size,
        assigned_manhour: sizeMinutes[size],
        end_date: dateAfter(sizeDueDays[size] ?? 21),
        x: point.x,
        y: point.y,
        keep,
      });
      savedId = result.task_id;
    });
    if (ok && savedId) {
      setDraft((d) => (d && d.id === current.id ? { ...d, savedId } : d));
      props.onRefresh();
    } else {
      setDraft((d) => (d && d.id === current.id ? null : d));
    }
  }
  /** もう1つ割る（まだ割っていなければ2つに割る）。新しいかけらは吹き出しで名前を書いてもらう。 */
  async function splitMore(task: Task) {
    const children = tasks.filter((t) => t.ParentTaskId === task.Id);
    await act(
      () => api.splitTask(task.Id, actor, planSplit(task, children), undefined, task.Revision),
      children.length ? "かけらを1つ割りました。名前を書いてください" : "2つに割りました。かけらに名前を書いてください",
      true,
    );
  }
  function completePiece(id: string) {
    const task = tasks.find((t) => t.Id === id);
    if (task) complete(task, false);
  }
  async function saveDraftArea(name: string, due: string) {
    if (!draftArea || draftArea.savedId || pending) return;
    const box = draftArea.box;
    const keep = keepFor(null);
    let savedId = "";
    setPending(true);
    try {
      const ok = await saveLayout(
        keepSpots(keep),
        async () => {
          const result = await api.colonyCreateArea(actor, name, due, box, keep);
          savedId = result.task_id;
        },
        `エリア「${name}」を作りました`,
      );
      if (ok && savedId) {
        setDraftArea((d) => (d && d.box === box ? { ...d, savedId } : d));
        const created = savedId;
        setAreaUndo((stack) => pushAreaUndo(stack, { kind: "created", id: created, name }));
        setEditingArea(created);
        props.onRefresh();
      }
    } finally {
      setPending(false);
    }
  }
  async function act(run: () => Promise<unknown>, done: string, refreshTasks = false) {
    if (pending) return false;
    setPending(true);
    try {
      await run();
      if (done) say(done);
      await queryClient.invalidateQueries({ queryKey: ["colony-org"] });
      void queryClient.invalidateQueries({ queryKey: ["colony-contributions"] });
      void queryClient.invalidateQueries({ queryKey: ["colony-achievements"] });
      if (refreshTasks) props.onRefresh();
      return true;
    } catch (error) {
      say(error instanceof Error ? error.message : String(error), true);
      return false;
    } finally {
      setPending(false);
    }
  }
  const nameOf = (id: string) => users.find((u) => u.Id === id)?.Name ?? "（不明）";
  /** 地面に浮かべる入力欄が画面の外へはみ出さないようにする。 */
  function keepInside(p: Point, h: number): Point {
    const rect = canvas.current?.getBoundingClientRect();
    if (!rect) return p;
    const half = 145;
    return {
      x: Math.max(half + 8, Math.min(rect.width - half - 8, p.x)),
      y: Math.max(8, Math.min(rect.height - h - 24, p.y)),
    };
  }

  /** エリアの枠を保存する。delta があれば中のお菓子も同じだけ動かす。 */
  function saveFrame(id: string, box: Box, delta: Point | null, sweetsAt?: { id: string; at: Point }[]) {
    const area = model.areas.find((a) => a.id === id);
    // 動かすときは中のお菓子も同じだけ動かす。大きさを変えるときはお菓子はそのまま（縮める限界の確認に使う）。
    const sweets = sweetsAt
      ? sweetsAt.map((s) => ({ task_id: s.id, x: s.at.x, y: s.at.y }))
      : delta && area
        ? area.sweets.map((s) => ({ task_id: s.id, x: s.x + delta.x, y: s.y + delta.y }))
        : [];
    const moving = delta || sweetsAt?.length;
    const keep = keepFor(moving ? null : id, new Set([id, ...sweets.map((s) => s.task_id)]));
    const spots: Record<string, ColonyPlacement> = { ...keepSpots(keep), [id]: spotOf(box) };
    for (const s of sweets) spots[s.task_id] = pointSpot(s);
    return saveLayout(spots, () => api.colonyArrange({ user_id: actor, areas: [{ task_id: id, ...box }], sweets, keep }));
  }
  /** 名前を付ける前の枠を捨てる（Delete・やめる）。元に戻すで、もう一度出せる。 */
  function discardDraftArea() {
    if (!draftArea || draftArea.savedId) return;
    const box = draftArea.box;
    setDraftArea(null);
    setAreaUndo((stack) => pushAreaUndo(stack, { kind: "draft", box }));
  }
  /**
   * エリアを消す。ほかのエリアのいまの枠も一緒に送って固める。固めないと、自動で並んでいる隣のエリアが
   * 消した跡へ詰まってきて、Ctrl+Z で元の枠へ戻せなくなる（2026-12-29）。消せたら消す前の値を返す。
   */
  async function removeArea(id: string, done: string) {
    const keep = keepFor(null, new Set([id]));
    const holder = { removed: null as { name: string; end_date: string; frame: Box | null } | null };
    setPending(true);
    try {
      const ok = await saveLayout(
        keepSpots(keep),
        async () => {
          holder.removed = await api.colonyDeleteArea(actor, id, keep);
        },
        done,
      );
      if (ok) props.onRefresh();
      return ok ? holder.removed : null;
    } finally {
      setPending(false);
    }
  }
  /** 選んでいるエリアを消す（2026-12-22 社長要望）。消せるのは中が空のエリアだけ（最終判断はサーバー）。 */
  async function deleteArea(id: string) {
    if (pending) return;
    const area = model.areas.find((a) => a.id === id);
    const name = area?.name || formatDisplayText(tasks.find((t) => t.Id === id)?.Name) || "エリア";
    const gone = await removeArea(id, `エリア「${name}」を消しました（Ctrl+Z で元に戻せます）`);
    if (!gone) return;
    setEditingArea(null);
    setAreaUndo((stack) =>
      pushAreaUndo(stack, { kind: "deleted", id, name: gone.name, endDate: gone.end_date, box: gone.frame ?? area?.box ?? null }),
    );
  }
  /** エリア編集で最後にした操作を元に戻す。戻せたときだけ、覚えている操作から外す。 */
  async function undoArea() {
    const entry = areaUndo[areaUndo.length - 1];
    if (!entry) {
      say(NOTHING_TO_UNDO);
      return;
    }
    if (pending) return;
    const drop = () => setAreaUndo((stack) => (stack[stack.length - 1] === entry ? stack.slice(0, -1) : stack.filter((e) => e !== entry)));
    if (entry.kind === "draft") {
      drop();
      setDraftArea({ box: entry.box });
      say(areaUndoMessage(entry));
      return;
    }
    if (entry.kind === "frame") {
      setPending(true);
      try {
        const ok = await saveFrame(entry.id, entry.box, null, entry.sweets);
        if (ok) {
          drop();
          say(areaUndoMessage(entry));
        }
      } finally {
        setPending(false);
      }
      return;
    }
    if (entry.kind === "created") {
      if (await removeArea(entry.id, areaUndoMessage(entry))) {
        drop();
        setEditingArea((current) => (current === entry.id ? null : current));
      }
      return;
    }
    // 消したエリアを、同じ名前・期日・枠で作り直す。IDが変わるので、前の操作の付け替えもする。
    const made = { id: "" };
    const keep: ColonyKeep = { areas: clearOf(frozenAreas(model.areas), entry.box), sweets: [] };
    const ok = await act(
      async () => {
        const result = await api.colonyCreateArea(actor, entry.name, entry.endDate, entry.box ?? undefined, keep);
        made.id = result.task_id;
      },
      areaUndoMessage(entry),
      true,
    );
    if (ok && made.id) {
      const newId = made.id;
      setAreaUndo((stack) => remapAreaUndo(stack.filter((e) => e !== entry), entry.id, newId));
      setEditingArea(newId);
    }
  }

  handlers.current = {
    pick(p, id) {
      if (tool === "chalk") {
        const policy = scene.current?.policyAt(p);
        const screen = scene.current?.screenAt(p) ?? { x: 0, y: 0 };
        setOverlay(
          policy
            ? { kind: "erase", policy, screen: keepInside(screen, 90) }
            : { kind: "chalk", world: p, screen: keepInside(screen, 150) },
        );
        return;
      }
      // お菓子を選ぶと、寄っていって書き換えられる吹き出しを出す。細かい操作は吹き出しの「詳細」から。
      props.onSelect(id);
      setPanel(null);
      setJustDropped(null);
      if (id) scene.current?.reveal(p);
    },
    enterNest() {
      if (mode !== "outside") return;
      setPanel(null);
      setOverlay(null);
      setTool(null);
      setMode("diving");
      scene.current?.focus({ x: nest.x, y: nest.y });
      scene.current?.zoom(2.4);
      window.setTimeout(() => {
        nestScene.current?.enter();
        nestScene.current?.setActive(true);
        scene.current?.setActive(false);
        setMode("inside");
      }, 520);
    },
    antRefusal(owner, from) {
      if (!user?.IsActive || !org) return "読み込み中です。少し待ってからつかんでください";
      if (!canMoveAnt(!!permissions?.AssignOthers, actor, owner)) return ANT_REFUSAL;
      if (!from) return null;
      // お菓子のまわりのアリは、外せる仕事が無ければ（着手済みだけなど）つかんだ瞬間に断る。
      const plan = planAntMove(crew, crewContext(), { member: owner, from, to: null });
      return plan.ok ? null : plan.reason;
    },
    antTargets(owner, from) {
      const ctx = crewContext();
      const targets = new Map<string, AntTarget>();
      for (const food of displayWorld.foods) {
        if (food.id === from) continue;
        if (food.draft) {
          targets.set(food.id, { ok: false, text: "置いたばかりのお菓子です。保存が終わるまで待ってください" });
          continue;
        }
        const plan = planAntMove(crew, ctx, { member: owner, from, to: food.id });
        targets.set(
          food.id,
          plan.ok
            ? {
                ok: true,
                text: plan.worked.length
                  ? "実績ごと付け替える（確かめます）"
                  : from
                    ? "ここへ移す"
                    : plan.taken.length > 1
                      ? `かけら${plan.taken.length}つを担当`
                      : "担当にする",
              }
            : { ok: false, text: plan.reason },
        );
      }
      return targets;
    },
    dropAnt(owner, from, to) {
      void moveAnt({ member: owner, from, to });
    },
    nestRoom(id) {
      if (tool === "dig") {
        if (id && permissions && canDigBelow(permissions, id)) setOverlay({ kind: "dig", parent: id });
        else if (id) say("ここには掘れません。掘れるのは社長と、その部屋を受け持つ課長です", true);
        return;
      }
      setFocusRoom(id);
      setNestPanel(id ? { kind: "room", id } : null);
      if (id) nestScene.current?.focusRoom(id);
    },
    nestAnt(id) {
      setNestPanel({ kind: "ant", id });
    },
    nestDrop(antId, from, to) {
      if (!permissions) return;
      if (to) {
        const room = layout.byId.get(to);
        if (!room) return;
        if (room.members.includes(antId)) return;
        if (!canEditRoom(permissions, to)) {
          say(`${room.name}の所属を決められるのは、社長と、この部屋を受け持つ課長です`, true);
          return;
        }
        void act(() => api.colonyJoin(actor, to, antId), `${nameOf(antId)}を${room.name}に所属させました`);
        return;
      }
      if (!from) return;
      const room = layout.byId.get(from);
      if (!room || !room.members.includes(antId)) return;
      if (!canEditRoom(permissions, from)) {
        say(`${room.name}から外せるのは、社長と、この部屋を受け持つ課長です`, true);
        return;
      }
      void act(() => api.colonyLeave(actor, from, antId), `${nameOf(antId)}を${room.name}から外しました`);
    },
    nestCanDrop(antId, room) {
      const target = layout.byId.get(room);
      return !!permissions && !!target && !target.members.includes(antId) && canEditRoom(permissions, room);
    },
    exitNest() {
      if (mode !== "inside") return;
      setNestPanel(null);
      setFocusRoom(null);
      setOverlay(null);
      setTool(null);
      setMode("surfacing");
      scene.current?.setActive(true);
      scene.current?.leaveNest();
      window.setTimeout(() => {
        nestScene.current?.setActive(false);
        setMode("outside");
      }, 420);
    },
    canDragSweet(id) {
      // 落としたばかりで保存を待っているお菓子は、実物が出てから動かす。
      if (draft && id === draft.id) return false;
      const food = world.foods.find((f) => f.id === id);
      if (!food || !user?.IsActive || !permissions) return false;
      // 置ける大きさまでなら動かせる。エリアを編集できる人（課長以上）はどれでも。
      return sizeKinds.indexOf(food.kind) <= permissions.MaxSweetSize || permissions.CreateArea;
    },
    moveSweet(id, to) {
      if (draft && id === draft.id) {
        setDraft({ ...draft, point: to });
        return;
      }
      const area = model.areas.find((a) => a.sweets.some((s) => s.id === id));
      const keep = keepFor(area?.id ?? null, new Set([id]));
      void saveLayout({ ...keepSpots(keep), [id]: pointSpot(to) }, () =>
        api.colonyArrange({ user_id: actor, areas: [], sweets: [{ task_id: id, ...to }], keep }),
      );
    },
    chalkLine(points, size) {
      void act(
        () =>
          api.colonyWritePolicy(actor, {
            kind: "line",
            text: "",
            x: points[0].x,
            y: points[0].y,
            size,
            points: points.map((p) => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]),
          }),
        "地面に線を引きました",
      );
    },
    erasePolicies(ids) {
      const wanted = new Set(ids);
      const message = erasedMessage((org?.Policies ?? []).filter((p) => wanted.has(p.Id)));
      // act は前の保存の最中だと何もしないので、その間にこすったものは消えたように見せず地面に戻す。
      void act(() => api.colonyErasePolicies(actor, ids), message).then((ok) => {
        if (!ok) scene.current?.restoreErased(ids);
      });
    },
    canEditAreas() {
      return !!permissions?.CreateArea && !!user?.IsActive;
    },
    drawArea(box) {
      if (!permissions?.CreateArea) {
        say("エリアを作れるのは課長以上です", true);
        return;
      }
      const problem = areaProblem(
        box,
        model.areas.map((a) => a.box),
      );
      if (problem) {
        say(problem, true);
        return;
      }
      setDraftArea({ box });
    },
    askDelete(id) {
      // 選んだお菓子を Delete キー（または詳細の「削除」）で消す。消せないと分かっているものは、聞く前に理由を出す。
      if (mode !== "outside" || !user?.IsActive || pending) return;
      const task = tasks.find((t) => t.Id === id);
      if (!task) return;
      const label = `「${formatDisplayText(task.Name) || "お菓子"}」`;
      const refusal = deleteRefusal(tasks, id, label, {
        actor,
        manager: !!permissions?.CreateArea,
        timing: new Set(timer ? [timer.TaskId] : []),
      });
      if (refusal) {
        say(refusal, true);
        return;
      }
      const food = world.foods.find((f) => f.id === (foodOf.get(id) ?? id));
      const rect = canvas.current?.getBoundingClientRect();
      const at = food ? scene.current?.screenAt(positionAt(food, Date.now())) : undefined;
      const screen = keepInside(at ?? { x: (rect?.width ?? 600) / 2, y: (rect?.height ?? 400) / 3 }, 130);
      setOverlay({ kind: "delete", task: id, label, pieces: subtreeOf(tasks, id).length - 1, screen });
    },
    editArea(id, box, delta) {
      const area = model.areas.find((a) => a.id === id);
      if (!area) return;
      // 元に戻すために、前の枠と、一緒に動かす中のお菓子の前の場所を覚えておく。
      const before: AreaUndo = {
        kind: "frame",
        id,
        name: area.name,
        box: { ...area.box },
        sweets: delta ? area.sweets.map((s) => ({ id: s.id, at: { x: s.x, y: s.y } })) : [],
      };
      void saveFrame(id, box, delta).then((ok) => {
        if (ok) setAreaUndo((stack) => pushAreaUndo(stack, before));
      });
    },
    pickArea(id) {
      setEditingArea(id);
    },
  };

  function crewContext(): CrewContext {
    return {
      actor,
      takeOver: !!permissions?.AssignOthers,
      active: new Set(activeUsers.map((u) => u.Id)),
      timing: new Set(timer ? [timer.TaskId] : []),
      nameOf,
      sweetName: (id) => formatDisplayText(tasks.find((t) => t.Id === id)?.Name) || "お菓子",
    };
  }
  /**
   * アリを動かす（担当にする・外す・付け替え）。聞かずにすぐ描き（新しい担当のアリがお菓子のまわりで待つ）、
   * 保存が通らなければ元に戻して理由を出す。渡すかけらの最終判断はサーバー（ColonyService.move_ant）。
   */
  async function moveAnt(move: AntMove, takeOver = false) {
    const index = crew;
    const ctx = crewContext();
    const plan = planAntMove(index, ctx, move);
    if (!plan.ok) {
      say(plan.reason, true);
      return;
    }
    if (!Object.keys(plan.changes).length) return;
    // 着手・実績のあるかけらは、描く前に「はい／いいえ」で確かめる。いいえなら何も変えない。
    if (plan.question && !takeOver) {
      askTakeover(move, plan.question);
      return;
    }
    setCrewOverlay((current) => ({ ...current, ...plan.changes }));
    const forget = (changes: Record<string, string>) =>
      setCrewOverlay((current) => {
        const next = { ...current };
        for (const [id, who] of Object.entries(changes)) if (next[id] === who) delete next[id];
        return next;
      });
    try {
      const result = await api.colonyMoveAnt(actor, move.member, move.from, move.to, takeOver);
      const actual = Object.fromEntries(result.changes.map((c) => [c.task_id, c.to_user_id]));
      // サーバーが実際に替えた分で描き直す（その間にほかの人が動かしていれば、予想と違うことがある）。
      forget(Object.fromEntries(Object.entries(plan.changes).filter(([id]) => !(id in actual))));
      setCrewOverlay((current) => ({ ...current, ...actual }));
      say(
        antMoveText(index, ctx, move, {
          kept: result.kept,
          home: result.home_user_id,
          taken: result.taken.map((t) => ({ id: t.task_id, from: t.from_user_id })),
          tookOver: (result.took_over ?? []).map((t) => ({ id: t.task_id, minutes: t.actual_minutes })),
        }),
      );
      props.onRefresh();
      // 再取得が別の変更で食い違っても、被せたままにしない。
      window.setTimeout(() => forget(actual), 15000);
    } catch (error) {
      forget(plan.changes);
      // 画面の写しが古く、サーバーで初めて着手・実績が分かったときも、同じ確認を出す。
      if (error instanceof ApiError && error.code === "takeover_confirm" && !takeOver) {
        askTakeover(move, error.message);
        return;
      }
      say(error instanceof Error ? error.message : String(error), true);
    }
  }
  function askTakeover(move: AntMove, question: string) {
    const food = move.to ? world.foods.find((f) => f.id === move.to) : undefined;
    const rect = canvas.current?.getBoundingClientRect();
    const at = food ? scene.current?.screenAt(positionAt(food, Date.now())) : undefined;
    const screen = keepInside(at ?? { x: (rect?.width ?? 600) / 2, y: (rect?.height ?? 400) / 3 }, 150);
    setOverlay({ kind: "takeover", move, question, screen });
  }

  useEffect(() => {
    const instance = mountScene(canvas.current!, layer.current!, () => sceneState.current, {
      pick: (point, id) => handlers.current?.pick(point, id),
      zoom: setZoom,
      enterNest: () => handlers.current?.enterNest(),
      // null は「つかめる」。?? で置き換えると全部断ってしまうので、handlers が無いときだけ待たせる。
      antRefusal: (owner, from) => (handlers.current ? handlers.current.antRefusal(owner, from) : "読み込み中です"),
      antTargets: (owner, from) => handlers.current?.antTargets(owner, from) ?? new Map(),
      dropAnt: (owner, from, to) => handlers.current?.dropAnt(owner, from, to),
      canDragSweet: (id) => handlers.current?.canDragSweet(id) ?? false,
      moveSweet: (id, to) => handlers.current?.moveSweet(id, to),
      chalkLine: (points, size) => handlers.current?.chalkLine(points, size),
      erasePolicies: (ids) => handlers.current?.erasePolicies(ids),
      canEditAreas: () => handlers.current?.canEditAreas() ?? false,
      drawArea: (box) => handlers.current?.drawArea(box),
      editArea: (id, box, delta) => handlers.current?.editArea(id, box, delta),
      pickArea: (id) => handlers.current?.pickArea(id),
      notice: (text) => say(text, true),
    });
    scene.current = instance;
    instance.viewpoint(0.27);
    const inside = mountNest(nestCanvas.current!, () => nestStateRef.current, {
      room: (id) => handlers.current?.nestRoom(id),
      ant: (id) => handlers.current?.nestAnt(id),
      drop: (antId, from, to) => handlers.current?.nestDrop(antId, from, to),
      canDrop: (antId, room) => handlers.current?.nestCanDrop(antId, room) ?? false,
      exit: () => handlers.current?.exitNest(),
      zoom: () => undefined,
      view: (level, room) => setNestView({ level, room }),
    });
    nestScene.current = inside;
    return () => {
      instance.destroy();
      inside.destroy();
    };
  }, []);
  useEffect(() => {
    if (!delivery) return;
    const timeout = window.setTimeout(() => setDelivery(null), 1700);
    return () => window.clearTimeout(timeout);
  }, [delivery]);
  // Delete キー: 選んでいるお菓子を消す（「消しますか？」を出す）。字を打っている欄の中では効かせない。
  const deleteKey = useRef<() => void>(() => undefined);
  deleteKey.current = () => {
    if (overlay) return;
    if (tool === "area") {
      // エリア編集中の Delete は、名前を付ける前の枠を捨てるか、選んでいるエリアを消す。お菓子は消さない。
      if (draftArea && !draftArea.savedId) discardDraftArea();
      else if (editingArea && permissions?.CreateArea) void deleteArea(editingArea);
      else say("消したいエリアの枠をクリックして選んでから Delete を押してください", true);
      return;
    }
    const id = panel === "task" ? selectedId : panel ? null : cardRoot?.Id ?? null;
    if (id) handlers.current?.askDelete(id);
  };
  useEffect(() => {
    const onDelete = (event: KeyboardEvent) => {
      if (event.key !== "Delete" || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      event.preventDefault();
      deleteKey.current();
    };
    window.addEventListener("keydown", onDelete);
    return () => window.removeEventListener("keydown", onDelete);
  }, []);
  // Ctrl+Z（⌘Z）: エリア編集中だけ、最後の操作を元に戻す。字を打っている欄の中ではその欄の取り消しに任せる。
  const undoKey = useRef<() => void>(() => undefined);
  undoKey.current = () => {
    if (tool === "area" && !overlay) void undoArea();
  };
  useEffect(() => {
    const onUndo = (event: KeyboardEvent) => {
      if (!isUndoKey(event) || event.repeat) return;
      const target = event.target as HTMLElement | null;
      if (target && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))) return;
      event.preventDefault();
      undoKey.current();
    };
    window.addEventListener("keydown", onUndo);
    return () => window.removeEventListener("keydown", onUndo);
  }, []);
  // エリア編集を終えたら、選んでいたエリアと元に戻す操作を忘れる（別の編集の続きで思わぬ所が戻らないように）。
  useEffect(() => {
    if (tool === "area") return;
    setEditingArea(null);
    setAreaUndo([]);
  }, [tool]);
  /** 消す（「消しますか？」で「消す」を押した）。割ったかけらを消したときは、残ったお菓子を選んだままにする。 */
  async function removeSweet(id: string, label: string) {
    const result = { parent: null as string | null };
    const ok = await act(
      async () => {
        result.parent = (await api.colonyDeleteSweet(actor, id)).parent_task_id;
      },
      `${label}を消しました`,
      true,
    );
    if (!ok) return;
    setOverlay(null);
    setPanel(null);
    setJustDropped(null);
    const parent = result.parent ? tasks.find((t) => t.Id === result.parent) : undefined;
    // 親がお菓子（エリアでない）なら、そのお菓子の吹き出しを出したままにする。
    props.onSelect(parent?.ParentTaskId ? foodOf.get(parent.Id) ?? parent.Id : null);
  }
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setPanel(null);
      setOverlay(null);
      setTool(null);
      setNestPanel(null);
      // 選んでいたお菓子の吹き出しも閉じる。保存中のものは、実物が出るまで消さない。
      selectRef.current(null);
      setDraftArea((d) => (d?.savedId ? d : null));
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, []);

  // 手持ちの欄はホイールでも横に送る（縦に回しても横へ）。巣の中から戻ったときは欄を作り直すので付け直す。
  useEffect(() => {
    const el = tray.current;
    if (!el) return;
    trayCheck();
    const onWheel = (event: WheelEvent) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      el.scrollBy({ left: Math.sign(delta) * trayUnit(el), behavior: "smooth" });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("resize", trayCheck);
    return () => {
      el.removeEventListener("wheel", onWheel);
      window.removeEventListener("resize", trayCheck);
    };
  }, [mode]);

  // 手持ちのお菓子をつかんで、地面へ落とす。
  useEffect(() => {
    if (!carry) return;
    const moveCarry = (e: PointerEvent) => setCarry((c) => (c ? { ...c, x: e.clientX, y: e.clientY } : c));
    const release = (e: PointerEvent) => {
      const size = carry.size;
      setCarry(null);
      const rect = canvas.current?.getBoundingClientRect();
      if (!rect || e.clientX < rect.left || e.clientX > rect.right || e.clientY < rect.top || e.clientY > rect.bottom) return;
      const screen = { x: e.clientX - rect.left, y: e.clientY - rect.top };
      const point = scene.current?.worldAt(screen);
      const frame = point ? scene.current?.frameAt(point) : null;
      if (!point || !frame) {
        say("エリア（枠で囲まれた区画）の中に落としてください", true);
        return;
      }
      // まず落とした場所にそのまま置き、寄っていった吹き出しで名前などを直接書いてもらう（2026-11-28 社長要望）。
      // 大きなお菓子ほど枠の内側へ寄せる（描いたお菓子が枠からはみ出さないように）。
      const at = clampInto(frame.box, point, sweetEdgeGap(sweetSize({ kind: sizeKinds[size] as SweetKind })));
      setPanel(null);
      props.onSelect(null);
      scene.current?.focus(at);
      void dropNow(frame.id, size, at);
    };
    window.addEventListener("pointermove", moveCarry);
    window.addEventListener("pointerup", release, { once: true });
    return () => {
      window.removeEventListener("pointermove", moveCarry);
      window.removeEventListener("pointerup", release);
    };
  }, [carry?.size]);

  function focus(task: Task) {
    props.onSelect(task.Id);
    setPanel("task");
    const position = positions.get(task.Id);
    if (position) scene.current?.focus(position);
  }
  /** follow = 巣まで運ぶ様子が見えるよう引いて見せる。吹き出しから1かけらずつ運ぶときは視点を動かさない。 */
  function complete(task: Task, follow = true) {
    // 完了は楽観更新。保存の往復を待たずに、かけらを巣へ運ぶ動きを始める（CLAUDE.md 5.7: ボタンを塞がない）。
    const food = world.foods.find((f) => f.id === (foodOf.get(task.Id) ?? task.Id));
    void props.onComplete(task.Id);
    if (food) {
      const point = positionAt(food, Date.now());
      if (follow) scene.current?.frameDelivery(point);
      setDelivery({
        ...point,
        id: task.Id,
        type: "drop",
        at: Date.now(),
        kind: food.kind,
        piece: food.bits ? 2 : 0,
        actor,
      });
    }
    setPanel(null);
  }
  async function submit(action: () => Promise<boolean>) {
    if (pending) return false;
    setPending(true);
    try {
      return await action();
    } finally {
      setPending(false);
    }
  }
  const needle = search.trim().toLocaleLowerCase();
  const listed = visibleTasks.filter(
    (task) =>
      (showClosed || !isTerminalTaskStatus(task.Status)) &&
      [task.Name, task.AssigneeName ?? ""].some((value) => value.toLocaleLowerCase().includes(needle)),
  );
  const parent = tasks.find((task) => task.Id === selected?.ParentTaskId);
  const inside = mode === "inside" || mode === "diving";
  const maxSize = permissions?.MaxSweetSize ?? (user?.IsTopManager ? sizeKinds.length - 1 : 0);
  const viewLabel = zoom < 76 ? "社長目線" : zoom < 134 ? "課長目線" : "現場目線";
  const cardBase = org
    ? {
        org,
        layout,
        users,
        viewer: actor,
        contributions,
        achievements,
        metric,
        periodLabel,
        busy: pending,
        onClose: () => {
          setNestPanel(null);
          setFocusRoom(null);
        },
        onSelectAnt: (id: string) => setNestPanel({ kind: "ant", id }),
      }
    : null;

  return (
    <section className={"colony colony-integrated mode-" + mode} aria-label="巣">
      <div className="field" ref={fieldRef}>
        <canvas
          ref={canvas}
          className="outside-canvas"
          tabIndex={0}
          aria-label="巣の外。ドラッグで移動、ホイールで拡大縮小、巣の入口をクリックすると巣の中へ"
        />
        <div ref={layer} className="field-annotations" aria-label="タスクと進捗の情報" />
        <canvas
          ref={nestCanvas}
          className="nest-canvas"
          tabIndex={-1}
          aria-label="巣の中。部屋をクリックするとメンバーが集まる。アリをつかんで部屋へ入れる"
        />
        <div className="dive-curtain" aria-hidden="true" />

        {!inside && (
          <>
            <div className="top-left">
              <button type="button" className="summary" onClick={() => setPanel(panel === "list" ? null : "list")}>
                <Icon name="list" /> タスク一覧 <span>{listed.length}</span>
              </button>
              {schedule && (
                <span className="pace-legend" title="エリアとお菓子の円グラフ。予定は、今日の終わりまでに進んでいるはずの量（着手日〜期日の稼働日で数える）">
                  <i className="done" />
                  予定どおり
                  <i className="ahead" />
                  予定より先
                  <i className="behind" />
                  不足
                  <i className="rest" />
                  これから
                </span>
              )}
            </div>
            <div className="top-right">
              <button type="button" className="tool-btn" onClick={props.onRefresh} aria-label="タスクを再取得">
                更新
              </button>
            </div>
            <div className="bottom-left">
              <span className="field-stat">
                未完了{" "}
                <b>{visibleTasks.filter((t) => !isTerminalTaskStatus(t.Status) && !parentIds.has(t.Id)).length}</b>
                <em />
                完了 <b>{world.delivered}</b>
              </span>
            </div>
            <div className="hotbar" role="toolbar" aria-label="手持ちと道具">
              <span className="hotbar-label">手持ち</span>
              {/* お菓子は8種類。欄の幅は4つ分のまま、左右の矢印・ホイール・横スワイプで送る（2026-12-10 社長要望）。 */}
              <div className="tray" style={{ "--tray-shown": TRAY_SHOWN } as CSSProperties}>
                <div className="tray-track" ref={tray} onScroll={trayCheck}>
                  {sizeKinds.map((kind, size) => {
                    const locked = size > maxSize || !user?.IsActive;
                    const span = sizeSpan[size] ? ` = ${sizeSpan[size]}` : "";
                    return (
                      <button
                        key={kind}
                        type="button"
                        className={"slot" + (locked ? " locked" : "")}
                        disabled={locked}
                        title={
                          locked
                            ? `${sweetSizeLabel[size]}を置けるのは${roleLabel[sizeNeed[size]]}${sizeNeed[size] === "president" ? "だけ" : "以上"}です`
                            : `${sweetSizeLabel[size]}をつかんでエリアへ落とす（見積 ${sizeMinutes[size] / 60}MH${span}）`
                        }
                        onPointerDown={(e: ReactPointerEvent) => {
                          if (locked) return;
                          e.preventDefault();
                          setOverlay(null);
                          setCarry({ size, x: e.clientX, y: e.clientY });
                        }}
                      >
                        <SweetIcon kind={kind} size={40} />
                        <small className={slotName[size].length >= 7 ? "longer" : slotName[size].length >= 6 ? "long" : undefined}>
                          {slotName[size]}
                        </small>
                        {/* 置いたときの見積の初期値（2026-12-08 社長要望）。数字は sizeMinutes から作る。 */}
                        <b className="slot-mh">{sizeMinutes[size] / 60}MH</b>
                        {locked && <i aria-hidden="true">🔒</i>}
                      </button>
                    );
                  })}
                </div>
                {trayEdge.left && (
                  <button type="button" className="tray-arrow left" aria-label="手持ちを左へ送る" onClick={() => trayStep(-1)}>
                    ‹
                  </button>
                )}
                {trayEdge.right && (
                  <button type="button" className="tray-arrow right" aria-label="手持ちを右へ送る" onClick={() => trayStep(1)}>
                    ›
                  </button>
                )}
              </div>
              <span className="hotbar-sep" />
              <button
                type="button"
                className={"slot tool" + (tool === "chalk" ? " on" : "") + (permissions?.WritePolicy ? "" : " locked")}
                disabled={!permissions?.WritePolicy}
                title={
                  permissions?.WritePolicy
                    ? "チョークで方針を書く（地面をドラッグで線、クリックで文字）"
                    : "チョークを使えるのは社長だけです"
                }
                onClick={() => {
                  setOverlay(null);
                  setTool(tool === "chalk" ? null : "chalk");
                }}
              >
                <span className="chalk-stick" aria-hidden="true" />
                <small>チョーク</small>
                {!permissions?.WritePolicy && <i aria-hidden="true">🔒</i>}
              </button>
              {/* 消しゴム（2026-12-15 社長指摘「地面のチョークや文字を消せるようにして」）。消せるのは書ける人（社長）と同じ。 */}
              <button
                type="button"
                className={"slot tool" + (tool === "eraser" ? " on" : "") + (permissions?.WritePolicy ? "" : " locked")}
                disabled={!permissions?.WritePolicy}
                title={
                  permissions?.WritePolicy
                    ? "消しゴムでチョークの線や字を消す（消したい所をこする・クリック）"
                    : "消しゴムを使えるのは社長だけです"
                }
                onClick={() => {
                  setOverlay(null);
                  setTool(tool === "eraser" ? null : "eraser");
                }}
              >
                <span className="eraser-block" aria-hidden="true" />
                <small>消しゴム</small>
                {!permissions?.WritePolicy && <i aria-hidden="true">🔒</i>}
              </button>
              <button
                type="button"
                className={"slot tool" + (tool === "area" ? " on" : "") + (permissions?.CreateArea ? "" : " locked")}
                disabled={!permissions?.CreateArea}
                title={
                  permissions?.CreateArea
                    ? "エリア（業務の区分け）を作る・動かす・大きさを変える"
                    : "エリアを作れるのは課長以上です"
                }
                onClick={() => {
                  setOverlay(null);
                  setTool(tool === "area" ? null : "area");
                }}
              >
                <Icon name="zone" size={26} />
                <small>エリア</small>
                {!permissions?.CreateArea && <i aria-hidden="true">🔒</i>}
              </button>
              <button type="button" className="slot tool nest-go" onClick={() => handlers.current?.enterNest()}>
                <span className="hole" aria-hidden="true" />
                <small>巣に入る</small>
              </button>
            </div>
            <div className="map-nav">
              {tool === "area" && (
                <button
                  type="button"
                  className="tool-btn"
                  title="エリア編集の最後の操作を元に戻す（Ctrl+Z）"
                  aria-label="元に戻す"
                  disabled={!areaUndo.length || pending}
                  onClick={() => void undoArea()}
                >
                  <Icon name="undo" />
                </button>
              )}
              <button
                type="button"
                className="tool-btn"
                title="全体表示"
                aria-label="全体表示"
                onClick={() => scene.current?.viewpoint(0.27)}
              >
                <Icon name="target" />
              </button>
              <label className="viewpoint">
                <b>{viewLabel}</b>
                <Icon name="down" size={12} />
                <select
                  aria-label="視点と倍率"
                  value=""
                  onChange={(e) => scene.current?.viewpoint(Number(e.currentTarget.value))}
                >
                  <option value="" disabled>
                    視点を選択
                  </option>
                  <option value=".27">社長目線 · 全体</option>
                  <option value="1">課長目線 · 100%</option>
                  <option value="2">現場目線 · 200%</option>
                </select>
              </label>
              <button type="button" className="tool-btn" aria-label="縮小" onClick={() => scene.current?.zoom(1 / 1.3)}>
                <Icon name="minus" />
              </button>
              <output aria-label="ズーム倍率">{zoom}%</output>
              <button type="button" className="tool-btn" aria-label="拡大" onClick={() => scene.current?.zoom(1.3)}>
                <Icon name="plus" />
              </button>
            </div>
            {!panel && !overlay && !draft && !draftArea && (
              <div className={"map-hint" + (groundTool ? " tool-hint" : "")}>
                {tool === "chalk"
                  ? "地面をドラッグして線を引く · クリックで文字を書く · 消すときは横の消しゴム · Escで終わる"
                  : tool === "eraser"
                    ? "消したい線や字の上をこする（クリックでも消える） · 赤くなったものが消える · Escで終わる"
                    : tool === "area"
                    ? "空いた地面をドラッグで新しいエリア · 枠の中をドラッグで移動 · 角や辺で大きさ · 右ドラッグで地図を動かす · 枠をクリックして Delete で消す · Ctrl+Z で元に戻す · Escで終わる"
                    : "お菓子をクリックで編集・ドラッグで場所を変える · 巣のまわりのアリをお菓子へ運ぶと担当、お菓子のアリを外へ出すと外す · 右ドラッグでも地図を動かせる · 巣の入口で巣の中へ"}
              </div>
            )}
            {panel && (
              <aside className={"panel panel-" + panel} aria-label={panel === "list" ? "タスク一覧" : "タスク編集"}>
                <div className="panel-head">
                  <h2>{panel === "list" ? "タスク一覧" : formatDisplayText(selected?.Name) || "タスク"}</h2>
                  <button type="button" className="tool-btn" aria-label="閉じる" onClick={() => setPanel(null)}>
                    <Icon name="close" />
                  </button>
                </div>
                {panel === "list" && (
                  <div className="food-list">
                    <label>
                      検索
                      <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="タスク名または担当者" />
                    </label>
                    <label className="colony-check">
                      <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> 完了・中止を表示
                    </label>
                    {listed.map((task) => (
                      <button type="button" key={task.Id} onClick={() => focus(task)}>
                        <span>
                          <b>{formatDisplayText(task.Name)}</b>
                          <small>
                            {task.AssigneeName || "担当未定"} · {statusName[task.Status] ?? task.Status}
                            {parentIds.has(task.Id) ? " · 親タスク" : ""}
                          </small>
                        </span>
                        <Icon name="arrow" size={14} />
                      </button>
                    ))}
                    {!listed.length && <p>該当するタスクがありません。</p>}
                  </div>
                )}
                {panel === "task" && selected && (
                  <TaskPanel
                    key={selected.Id}
                    task={selected}
                    parent={parent}
                    leaf={!parentIds.has(selected.Id)}
                    canEdit={colonyCanEdit(selected, user)}
                    pending={pending}
                    maxDue={parent?.EndDate || project?.EndDate}
                    onMemo={(memo) => submit(() => props.onSaveMemo(selected.Id, memo))}
                    onEstimate={(minutes) => submit(() => props.onSaveEstimate(selected.Id, minutes))}
                    onDue={(date) => submit(() => props.onSaveDue(selected.Id, date))}
                    onDetail={() => props.onOpenDetail(selected.Id)}
                    onSplit={() => props.onOpenSplit(selected.Id)}
                    onComplete={() => void complete(selected)}
                    onReopen={() => void submit(() => props.onReopen(selected.Id))}
                    onToday={
                      selected.AssigneeUserId === actor && user?.IsActive
                        ? () => void submit(() => props.onOpenToday(selected.Id))
                        : undefined
                    }
                    onDelete={parent && user?.IsActive ? () => handlers.current?.askDelete(selected.Id) : undefined}
                  />
                )}
              </aside>
            )}
          </>
        )}

        {inside && (
          <>
            <div className="top-left nest-title">
              <span className="nest-badge">巣の中</span>
              <small>{org ? `${roleLabel[viewerRole]}として見ています` : "読み込み中…"}</small>
            </div>
            <div className="hotbar nest-hotbar" role="toolbar" aria-label="巣の中の道具">
              <button type="button" className="slot tool" onClick={() => handlers.current?.exitNest()}>
                <Icon name="home" size={24} />
                <small>地上へ</small>
              </button>
              <button
                type="button"
                className={"slot tool" + (tool === "dig" ? " on" : "") + (permissions && (permissions.EditAllTeams || permissions.EditableTeamIds.length) ? "" : " locked")}
                disabled={!permissions || !(permissions.EditAllTeams || permissions.EditableTeamIds.length)}
                title="部屋を掘る（掘り始める部屋をクリック）。掘れるのは社長と、部屋を受け持つ課長です"
                onClick={() => setTool(tool === "dig" ? null : "dig")}
              >
                <span className="pick" aria-hidden="true">⛏</span>
                <small>部屋を掘る</small>
              </button>
              <button type="button" className="slot tool" onClick={() => nestScene.current?.overview()}>
                <Icon name="layers" size={24} />
                <small>全体</small>
              </button>
              <button
                type="button"
                className="slot tool"
                onClick={() => {
                  setFocusRoom(STORAGE_ROOM);
                  setNestPanel({ kind: "room", id: STORAGE_ROOM });
                  nestScene.current?.focusRoom(STORAGE_ROOM);
                }}
              >
                <span className="pile-icon" aria-hidden="true" />
                <small>食料庫</small>
              </button>
              {permissions?.ManageMembers && (
                <button
                  type="button"
                  className={"slot tool" + (nestPanel?.kind === "members" ? " on" : "")}
                  title="新しいメンバーを巣に入れる・外したメンバーを戻す"
                  onClick={() => setNestPanel(nestPanel?.kind === "members" ? null : { kind: "members" })}
                >
                  <span className="pick" aria-hidden="true">＋</span>
                  <small>メンバー</small>
                </button>
              )}
            </div>
            {org && (
              <NestBoard
                data={achievements}
                loading={achievementsQuery.isLoading}
                level={nestView.level}
                roomId={focusRoom && focusRoom !== STORAGE_ROOM && focusRoom !== NURSERY_ROOM ? focusRoom : nestView.room}
                metric={metric}
                onMetric={setMetric}
                period={period}
                onPeriod={setPeriod}
                org={org}
                layout={layout}
                users={users}
                viewer={actor}
                onSelectAnt={(id) => setNestPanel({ kind: "ant", id })}
                onSelectRoom={(id) => {
                  setFocusRoom(id);
                  setNestPanel({ kind: "room", id });
                  nestScene.current?.focusRoom(id);
                }}
              />
            )}
            {!nestPanel && !overlay && (
              <div className="map-hint nest-hint">
                {tool === "dig"
                  ? "掘り始める部屋をクリック（光っている部屋に掘れます）"
                  : "部屋をクリックするとメンバーが集まる · アリをつかんで部屋へ入れる / 外へ出すと所属を外す · 引いていくと地上へ"}
              </div>
            )}
            {cardBase && nestPanel?.kind === "ant" && (
              <AntCard
                {...cardBase}
                userId={nestPanel.id}
                focusRoom={focusRoom}
                onRole={(role) =>
                  void act(() => api.colonySetRole(actor, nestPanel.id, role), `${nameOf(nestPanel.id)}を${roleLabel[role]}にしました`)
                }
                onLeader={(roomId) =>
                  void act(
                    () => api.colonyUpdateRoom(actor, roomId, { leader_user_id: nestPanel.id }),
                    `${nameOf(nestPanel.id)}を${layout.byId.get(roomId)?.name ?? "部屋"}の主にしました`,
                  )
                }
                onLeave={(roomId) =>
                  void act(
                    () => api.colonyLeave(actor, roomId, nestPanel.id),
                    `${nameOf(nestPanel.id)}を${layout.byId.get(roomId)?.name ?? "部屋"}から外しました`,
                  )
                }
                onRemove={
                  permissions?.ManageMembers && nestPanel.id !== actor && !users.find((u) => u.Id === nestPanel.id)?.IsTopManager
                    ? () => {
                        const name = nameOf(nestPanel.id);
                        void act(() => api.colonyRemoveMember(actor, nestPanel.id), `${name}を巣から外しました（記録は残っています）`, true).then(
                          (ok) => {
                            if (!ok) return;
                            setNestPanel(null);
                            void queryClient.invalidateQueries({ queryKey: ["meta"] });
                          },
                        );
                      }
                    : undefined
                }
              />
            )}
            {nestPanel?.kind === "members" && (
              <MembersCard
                roomName={
                  focusRoom && focusRoom !== ROOT_ROOM && focusRoom !== STORAGE_ROOM && focusRoom !== NURSERY_ROOM
                    ? layout.byId.get(focusRoom)?.name ?? null
                    : null
                }
                removed={org?.Removed ?? []}
                busy={pending}
                onAdd={async (name) => {
                  const room =
                    focusRoom && focusRoom !== ROOT_ROOM && focusRoom !== STORAGE_ROOM && focusRoom !== NURSERY_ROOM ? focusRoom : null;
                  const ok = await act(() => api.colonyAddMember(actor, name, room), `${name}を巣に入れました`, true);
                  if (ok) void queryClient.invalidateQueries({ queryKey: ["meta"] });
                  return ok;
                }}
                onRestore={(id) => {
                  const name = org?.Removed?.find((u) => u.Id === id)?.Name ?? "";
                  void act(() => api.colonyRestoreMember(actor, id), `${name}を戻しました`, true).then((ok) => {
                    if (ok) void queryClient.invalidateQueries({ queryKey: ["meta"] });
                  });
                }}
                onClose={() => setNestPanel(null)}
              />
            )}
            {cardBase && nestPanel?.kind === "room" && (nestPanel.id === STORAGE_ROOM || nestPanel.id === NURSERY_ROOM) && (
              <StoreCard {...cardBase} kind={nestPanel.id === STORAGE_ROOM ? "storage" : "nursery"} />
            )}
            {cardBase && nestPanel?.kind === "room" && nestPanel.id !== STORAGE_ROOM && nestPanel.id !== NURSERY_ROOM && (
              <RoomCard
                {...cardBase}
                roomId={nestPanel.id}
                onRename={(name) => void act(() => api.colonyUpdateRoom(actor, nestPanel.id, { name }), "部屋の名前を変えました")}
                onEmblem={(emblemName) =>
                  void act(() => api.colonyUpdateRoom(actor, nestPanel.id, { emblem: emblemName }), "紋章を変えました")
                }
                onDig={(parentId) => setOverlay({ kind: "dig", parent: parentId })}
                onFill={() =>
                  void act(() => api.colonyFillRoom(actor, nestPanel.id), "部屋を埋めました").then((ok) => {
                    if (ok) {
                      setNestPanel(null);
                      setFocusRoom(null);
                    }
                  })
                }
              />
            )}
          </>
        )}

        {cardRoot && cardFood && (
          <SweetCard
            key={cardRoot.Id}
            scene={scene.current}
            at={{ x: cardFood.x, y: cardFood.y }}
            radius={cardFood.size ?? 30}
            root={cardRoot}
            tasks={visibleTasks}
            kind={cardFood.kind as SweetKind}
            busy={pending}
            focusName={justDropped === cardRoot.Id}
            pace={cardFood.pace}
            actions={{
              canEdit: (task) => colonyCanEdit(task, user),
              onRename: (id, name) => void props.onRename(id, name),
              onEstimate: (id, minutes) => void props.onSaveEstimate(id, minutes),
              onDue: (id, date) => void props.onSaveDue(id, date),
              onSplit: (task) => void splitMore(task),
              onComplete: (id) => completePiece(id),
              onReopen: (id) => void props.onReopen(id),
            }}
            onFinish={() => complete(cardRoot)}
            onDetail={() => setPanel("task")}
          />
        )}
        {!inside && draftArea && draftAreaShown && !draftArea.savedId && (
          <AreaBubble
            scene={scene.current}
            box={draftArea.box}
            busy={pending}
            onCancel={discardDraftArea}
            onSave={(name, due) => void saveDraftArea(name, due)}
          />
        )}
        {overlay?.kind === "chalk" && (
          <FloatingForm
            screen={overlay.screen}
            label="チョークで書く方針"
            placeholder="例: お客様の時間を大切に"
            busy={pending}
            onCancel={() => setOverlay(null)}
            onSave={(text) =>
              void act(
                () =>
                  api.colonyWritePolicy(actor, {
                    kind: "text",
                    text,
                    x: overlay.world.x,
                    y: overlay.world.y,
                    size: 1.6,
                    points: [],
                  }),
                "地面に方針を書きました",
              ).then((ok) => ok && setOverlay(null))
            }
          />
        )}
        {overlay?.kind === "erase" && (
          <div className="floating-form" style={{ left: overlay.screen.x, top: overlay.screen.y } as CSSProperties}>
            <p>この方針を消しますか？</p>
            <div className="actions">
              <button
                type="button"
                className="tool-btn danger"
                disabled={pending}
                onClick={() =>
                  void act(() => api.colonyErasePolicy(actor, overlay.policy), "方針を消しました").then(
                    (ok) => ok && setOverlay(null),
                  )
                }
              >
                消す
              </button>
              <button type="button" className="tool-btn" onClick={() => setOverlay(null)}>
                やめる
              </button>
            </div>
          </div>
        )}
        {overlay?.kind === "delete" && (
          <div
            className="floating-form delete-confirm"
            role="alertdialog"
            aria-label="お菓子を消す"
            style={{ left: overlay.screen.x, top: overlay.screen.y } as CSSProperties}
          >
            <p>{overlay.label}を消しますか？</p>
            <small>
              {overlay.pieces > 0 ? `割ったかけら${overlay.pieces}つも一緒に消えます。` : ""}消すと元には戻せません。
            </small>
            <div className="actions">
              <button
                type="button"
                className="tool-btn danger"
                disabled={pending}
                autoFocus
                onClick={() => void removeSweet(overlay.task, overlay.label)}
              >
                消す
              </button>
              <button type="button" className="tool-btn" onClick={() => setOverlay(null)}>
                やめる
              </button>
            </div>
          </div>
        )}
        {overlay?.kind === "takeover" && (
          <div
            className="floating-form delete-confirm"
            role="alertdialog"
            aria-label="実績ごと付け替える"
            style={{ left: overlay.screen.x, top: overlay.screen.y } as CSSProperties}
          >
            <p>{overlay.question}</p>
            <small>はいを押すと、担当と実績の記録が新しい人に替わります（タスクの実績の合計は変わりません）。</small>
            <div className="actions">
              <button
                type="button"
                className="tool-btn danger"
                autoFocus
                onClick={() => {
                  const move = overlay.move;
                  setOverlay(null);
                  void moveAnt(move, true);
                }}
              >
                はい
              </button>
              <button type="button" className="tool-btn" onClick={() => setOverlay(null)}>
                いいえ
              </button>
            </div>
          </div>
        )}
        {overlay?.kind === "dig" && (
          <DigForm
            parentName={layout.byId.get(overlay.parent)?.name ?? "部屋"}
            busy={pending}
            onCancel={() => setOverlay(null)}
            onSave={(name) =>
              void act(
                () => api.colonyDigRoom(actor, overlay.parent === ROOT_ROOM ? null : overlay.parent, name),
                `「${name}」の部屋を掘りました`,
              ).then((ok) => {
                if (ok) {
                  setOverlay(null);
                  setTool(null);
                }
              })
            }
          />
        )}
        {carry && (
          <div className="carry-ghost" style={{ left: carry.x, top: carry.y } as CSSProperties} aria-hidden="true">
            <SweetIcon kind={sizeKinds[carry.size]} size={64} />
          </div>
        )}
        {toast && (
          <div className={"colony-toast" + (toast.error ? " error" : "")} role="status">
            {toast.text}
          </div>
        )}
      </div>
    </section>
  );
}

function FloatingForm({
  screen,
  label,
  placeholder,
  busy,
  onSave,
  onCancel,
}: {
  screen: Point;
  label: string;
  placeholder: string;
  busy: boolean;
  onSave: (text: string) => void;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <form
      className="floating-form"
      style={{ left: screen.x, top: screen.y } as CSSProperties}
      onSubmit={(e) => {
        e.preventDefault();
        if (text.trim()) onSave(text.trim());
      }}
    >
      <label>
        {label}
        <input autoFocus value={text} placeholder={placeholder} onChange={(e) => setText(e.target.value)} />
      </label>
      <div className="actions">
        <button className="primary" disabled={busy || !text.trim()}>
          書く
        </button>
        <button type="button" className="tool-btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}

function AreaBubble({
  scene,
  box,
  busy,
  onSave,
  onCancel,
}: {
  scene: SceneApi | undefined;
  box: Box;
  busy: boolean;
  onSave: (name: string, due: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  const [due, setDue] = useState(dateAfter(90));
  const at = useMemo(() => ({ x: box.x + box.w, y: box.y + box.h / 2 }), [box]);
  const atLeft = useMemo(() => ({ x: box.x, y: box.y + box.h / 2 }), [box]);
  return (
    <GroundBubble
      scene={scene}
      at={at}
      atLeft={atLeft}
      className="area-bubble"
      onSubmit={() => {
        if (name.trim()) onSave(name.trim(), due);
      }}
    >
      <p className="bubble-lead">ここに新しいエリアを作ります</p>
      <p className="bubble-ask">エリアは業務のざっくりとした区分けです。名前を入れてください</p>
      <label>
        エリアの名前
        <input data-autofocus="" value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        期日
        <input type="date" required value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      <div className="actions">
        <button className="primary" disabled={busy || !name.trim()}>
          作る
        </button>
        <button type="button" className="tool-btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </GroundBubble>
  );
}

function DigForm({
  parentName,
  busy,
  onSave,
  onCancel,
}: {
  parentName: string;
  busy: boolean;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const [name, setName] = useState("");
  return (
    <form
      className="center-card"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) onSave(name.trim());
      }}
    >
      <h3>⛏ {parentName}の下に部屋を掘る</h3>
      <label>
        新しい部屋（チーム）の名前
        <input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="例: 企画二係" />
      </label>
      <div className="actions">
        <button className="primary" disabled={busy || !name.trim()}>
          掘る
        </button>
        <button type="button" className="tool-btn" onClick={onCancel}>
          やめる
        </button>
      </div>
    </form>
  );
}

function TaskPanel({
  task,
  parent,
  leaf,
  canEdit,
  pending,
  maxDue,
  onMemo,
  onEstimate,
  onDue,
  onDetail,
  onSplit,
  onComplete,
  onReopen,
  onToday,
  onDelete,
}: {
  task: Task;
  parent: Task | undefined;
  leaf: boolean;
  canEdit: boolean;
  pending: boolean;
  maxDue: string | undefined;
  onMemo: (memo: string) => Promise<boolean>;
  onEstimate: (minutes: number) => Promise<boolean>;
  onDue: (date: string) => Promise<boolean>;
  onDetail: () => void;
  onSplit: () => void;
  onComplete: () => void;
  onReopen: () => void;
  onToday: (() => void) | undefined;
  /** エリア（一番上のタスク）には出さない。消せるかの確かめは押したとき（理由はトーストで出す）。 */
  onDelete: (() => void) | undefined;
}) {
  const [memo, setMemo] = useState(task.Memo ?? "");
  const [estimate, setEstimate] = useState(String(task.AssignedManHour / 60));
  const [due, setDue] = useState(task.EndDate);
  useEffect(() => setMemo(task.Memo ?? ""), [task.Memo]);
  useEffect(() => setEstimate(String(task.AssignedManHour / 60)), [task.AssignedManHour]);
  useEffect(() => setDue(task.EndDate), [task.EndDate]);
  const terminal = isTerminalTaskStatus(task.Status);
  return (
    <div className="task-body">
      <div className="task-meta">
        <span>{task.AssigneeName || "担当未定"}</span>
        <span>{statusName[task.Status] ?? task.Status}</span>
        <span>{Math.round(task.ProgressRate)}%</span>
      </div>
      <p className="requirement">
        {parent && <>{formatDisplayText(parent.Name)} 配下 · </>}期日 {task.EndDate} · 実績{" "}
        {(task.ActualManHour / 60).toLocaleString("ja-JP", { maximumFractionDigits: 2 })} MH
      </p>
      {canEdit && !terminal && (
        <div className="colony-edit-fields">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void onMemo(memo);
            }}
          >
            <label>
              メモ
              <textarea aria-label="メモ" rows={2} value={memo} onChange={(e) => setMemo(e.target.value)} />
            </label>
            <button className="tool-btn" disabled={pending || memo === (task.Memo ?? "")}>
              メモを保存
            </button>
          </form>
          <div className="form-row">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void onEstimate(Math.round(Number(estimate) * 60));
              }}
            >
              <label>
                見積MH
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  required
                  value={estimate}
                  onChange={(e) => setEstimate(e.target.value)}
                />
              </label>
              <button className="tool-btn" disabled={pending || Number(estimate) * 60 === task.AssignedManHour}>
                見積を保存
              </button>
            </form>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void onDue(due);
              }}
            >
              <label>
                期日
                <input type="date" required max={maxDue || undefined} value={due} onChange={(e) => setDue(e.target.value)} />
              </label>
              <button className="tool-btn" disabled={pending || !due || due === task.EndDate}>
                期日を保存
              </button>
            </form>
          </div>
        </div>
      )}
      {(terminal || !canEdit) && task.Memo && <p className="requirement">{formatDisplayText(task.Memo)}</p>}
      <div className="actions">
        <button type="button" className="tool-btn" onClick={onDetail}>
          タスク詳細
        </button>
        {canEdit && !terminal && (
          <button type="button" className="tool-btn" disabled={pending} onClick={onSplit}>
            分割
          </button>
        )}
        {leaf && onToday && !terminal && (
          <button type="button" className="tool-btn" disabled={pending} onClick={onToday}>
            Todayで作業
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            className="tool-btn danger"
            disabled={pending}
            title="置いたけれど要らなくなったお菓子を消します（Delete キーでも消せます）"
            onClick={onDelete}
          >
            削除
          </button>
        )}
      </div>
      {canEdit && !terminal && (
        <button type="button" className="primary" disabled={pending} onClick={onComplete}>
          {leaf ? "完了して巣へ届ける" : "親タスクを完了"}
        </button>
      )}
      {canEdit && task.Status === "Completion" && (
        <button type="button" className="primary" disabled={pending} onClick={onReopen}>
          完了を解除
        </button>
      )}
    </div>
  );
}
