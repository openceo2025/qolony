"""巣の中で見せる成果。ランキングと同じ4つの数字を、人とチーム（部屋）でまとめる純粋関数。

数え方はランキング（services/core.py の _build_metric_row_from_accumulator）と同じにする。
人の数字の公開の決まりもランキングと同じで、ここでは扱わない（apply_publication_rule を使う側で決める）。
"""

from __future__ import annotations

from dataclasses import dataclass

from app.tms_core.domain.metrics import calculate_speed_score

METRICS = ("OutputVolume", "WorkSpeed", "EducationEfficiency", "TeachingTime")


@dataclass(frozen=True)
class PersonSums:
    """1人分の、期間内に完了した仕事の集計（分）。"""

    UserId: str
    OutputMinutes: int
    EffortMinutes: int
    EducationOutputMinutes: int
    EducationEffortMinutes: int
    TeachingMinutes: int


@dataclass(frozen=True)
class Score:
    """4つの数字。チームでは、成果量と教育時間に一人あたりも持つ。"""

    MemberCount: int
    OutputVolume: int
    OutputPerPerson: float
    WorkSpeed: float
    EducationEfficiency: float
    TeachingTime: int
    TeachingPerPerson: float


def score_of(members: list[PersonSums]) -> Score:
    """何人分かをまとめて4つの数字にする。速さと教育効率は足した成果 ÷ 足した実績で出す（平均の平均にしない）。"""
    count = len(members)
    output = sum(max(0, m.OutputMinutes) for m in members)
    effort = sum(max(0, m.EffortMinutes) for m in members)
    education_output = sum(max(0, m.EducationOutputMinutes) for m in members)
    education_effort = sum(max(0, m.EducationEffortMinutes) for m in members)
    teaching = sum(max(0, m.TeachingMinutes) for m in members)
    return Score(
        MemberCount=count,
        OutputVolume=output,
        OutputPerPerson=round(output / count, 1) if count else 0.0,
        WorkSpeed=calculate_speed_score(output, effort),
        # ランキングと同じく、教師つきの仕事は実績の半分で終われば 100（基準）とみなす。
        EducationEfficiency=calculate_speed_score(education_output, education_effort, expected_effort_factor=0.5),
        TeachingTime=teaching,
        TeachingPerPerson=round(teaching / count, 1) if count else 0.0,
    )


def person_value(sums: PersonSums, metric: str) -> float:
    """1人の、その数字の値。ランキングの値と同じ。"""
    score = score_of([sums])
    return float(getattr(score, metric))


def team_value(score: Score, metric: str) -> float:
    """チーム同士を比べるときの値。

    成果量と教育時間は一人あたりで比べる。合計で比べると人の多いチームが必ず上に来て、
    少人数でよく運んでいるチームを評価できない（2026-11-26 社長決定: チームは一人あたりも出す）。
    """
    if metric == "OutputVolume":
        return score.OutputPerPerson
    if metric == "TeachingTime":
        return score.TeachingPerPerson
    return float(getattr(score, metric))


def rank_of(values: dict[str, float]) -> dict[str, int]:
    """大きい順の順位。同じ値は同じ順位にして、次は飛ばす（1, 2, 2, 4）。ランキング画面と同じ並べ方。"""
    ordered = sorted(values.items(), key=lambda item: (-item[1], item[0]))
    ranks: dict[str, int] = {}
    previous: float | None = None
    rank = 0
    for index, (key, value) in enumerate(ordered, start=1):
        if previous is None or value != previous:
            rank = index
            previous = value
        ranks[key] = rank
    return ranks
