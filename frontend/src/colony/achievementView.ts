// 巣の中で見せる成果（ランキングと同じ4つの数字）を、画面に出す形へ並べる純粋関数。
// 数字そのものはサーバー（services/colony.achievements）が数え、公開の決まりもサーバーで当てる。
import type { ColonyAchievements, ColonyMetric, ColonyRoomRanking, ColonyScore } from "../types";

export const METRICS: ColonyMetric[] = ["OutputVolume", "WorkSpeed", "EducationEfficiency", "TeachingTime"];

export const metricLabel: Record<ColonyMetric, string> = {
  OutputVolume: "成果量",
  WorkSpeed: "業務スピード",
  EducationEfficiency: "教育効率",
  TeachingTime: "教育時間",
};

export const metricHelp: Record<ColonyMetric, string> = {
  OutputVolume: "期間内に完了した仕事の見積の合計",
  WorkSpeed: "成果量 ÷ 実績 × 100。100 が見積どおりの速さ",
  EducationEfficiency: "教師つきの仕事の成果量 ÷ 実績 × 200。100 が基準",
  TeachingTime: "教師として付いた OJT の時間",
};

export const periodOptions = [
  { value: 1, label: "今月" },
  { value: 3, label: "3か月" },
  { value: 6, label: "半年" },
  { value: 12, label: "1年" },
] as const;

/** 人の値を出す形。成果量は分を MH に、速さと教育効率は整数、教育時間は分。 */
export function formatMetric(metric: ColonyMetric, value: number) {
  if (metric === "OutputVolume") return `${(value / 60).toLocaleString("ja-JP", { maximumFractionDigits: 1 })}MH`;
  if (metric === "TeachingTime") return `${Math.round(value).toLocaleString("ja-JP")}分`;
  return Math.round(value).toLocaleString("ja-JP");
}

/**
 * チームの値。チーム同士は成果量・教育時間を一人あたりで比べるので、それを主に出し、合計を添える。
 * 速さと教育効率は割り算の値なので、そのまま。
 */
export function teamFigure(metric: ColonyMetric, score: ColonyScore) {
  if (metric === "OutputVolume")
    return {
      main: `${formatMetric(metric, score.OutputPerPerson)}/人`,
      sub: `合計 ${formatMetric(metric, score.OutputVolume)} · ${score.MemberCount}人`,
    };
  if (metric === "TeachingTime")
    return {
      main: `${formatMetric(metric, score.TeachingPerPerson)}/人`,
      sub: `合計 ${formatMetric(metric, score.TeachingTime)} · ${score.MemberCount}人`,
    };
  return { main: formatMetric(metric, score[metric]), sub: `${score.MemberCount}人` };
}

export interface ScoreTag {
  rank: number | null;
  text: string;
}

/** 巣の中のキャンバスに描く札。引いたときは部屋（チーム同士の順位）、寄ったときはアリ（部屋の中の順位）。 */
export interface NestScores {
  metric: ColonyMetric;
  rooms: Map<string, ScoreTag>;
  /** 会社全体での順位と値。見えない人は入れない。 */
  ants: Map<string, ScoreTag>;
  /** 部屋ごとの、その部屋の中での順位。見えない人は入れない。 */
  inRoom: Map<string, Map<string, number>>;
}

export function nestScores(data: ColonyAchievements, metric: ColonyMetric): NestScores {
  const rooms = new Map<string, ScoreTag>();
  const inRoom = new Map<string, Map<string, number>>();
  for (const team of data.Teams) {
    if (team.Score.MemberCount) rooms.set(team.TeamId, { rank: team.Ranks[metric], text: teamFigure(metric, team.Score).main });
    inRoom.set(team.TeamId, new Map(team.Members[metric].Entries.map((e) => [e.UserId, e.Rank])));
  }
  const ants = new Map<string, ScoreTag>();
  for (const person of data.People) {
    const value = person.Values[metric];
    if (value !== null) ants.set(person.UserId, { rank: person.Ranks[metric], text: formatMetric(metric, value) });
  }
  return { metric, rooms, ants, inRoom };
}

export interface BoardRow {
  id: string;
  rank: number | null;
  main: string;
  sub?: string;
}

/** チーム同士の順位表。誰もいない部屋は順位なしで最後に回す。 */
export function teamBoard(data: ColonyAchievements, metric: ColonyMetric): BoardRow[] {
  return data.Teams.map((team) => {
    if (!team.Score.MemberCount) return { id: team.TeamId, rank: null, main: "—", sub: "まだ誰もいない" };
    const figure = teamFigure(metric, team.Score);
    return { id: team.TeamId, rank: team.Ranks[metric], main: figure.main, sub: figure.sub };
  }).sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
}

/** 部屋の中の順位表。roomId が無い・部屋が見つからないときは会社全体（社長室）。 */
export function roomBoard(
  data: ColonyAchievements,
  metric: ColonyMetric,
  roomId: string | null,
): { rows: BoardRow[]; hidden: number; whole: boolean } {
  const team = roomId ? data.Teams.find((t) => t.TeamId === roomId) : undefined;
  const ranking: ColonyRoomRanking = team ? team.Members[metric] : data.Everyone[metric];
  return {
    rows: ranking.Entries.map((e) => ({ id: e.UserId, rank: e.Rank, main: formatMetric(metric, e.Value) })),
    hidden: ranking.Hidden,
    whole: !team,
  };
}
