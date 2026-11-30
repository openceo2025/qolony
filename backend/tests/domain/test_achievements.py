from __future__ import annotations

from app.tms_core.domain.achievements import PersonSums, person_value, rank_of, score_of, team_value


def _sums(uid: str, output: int, effort: int, edu_out: int = 0, edu_eff: int = 0, teaching: int = 0) -> PersonSums:
    return PersonSums(
        UserId=uid,
        OutputMinutes=output,
        EffortMinutes=effort,
        EducationOutputMinutes=edu_out,
        EducationEffortMinutes=edu_eff,
        TeachingMinutes=teaching,
    )


def test_person_value_matches_the_ranking_numbers() -> None:
    person = _sums("a", output=600, effort=300, edu_out=120, edu_eff=120, teaching=45)
    assert person_value(person, "OutputVolume") == 600
    assert person_value(person, "WorkSpeed") == 200.0
    # 教師つきの仕事は実績の半分で終われば 100。120 / (120 * 0.5) = 200
    assert person_value(person, "EducationEfficiency") == 200.0
    assert person_value(person, "TeachingTime") == 45


def test_team_speed_is_total_output_over_total_effort_not_an_average_of_speeds() -> None:
    team = score_of([_sums("a", 600, 300), _sums("b", 60, 60)])
    assert team.MemberCount == 2
    assert team.OutputVolume == 660
    assert team.OutputPerPerson == 330.0
    # 平均の平均なら (200 + 100) / 2 = 150 になるが、足した成果 ÷ 足した実績で出す。
    assert round(team.WorkSpeed, 1) == 183.3


def test_teams_compare_output_and_teaching_per_person() -> None:
    big = score_of([_sums("a", 300, 300, teaching=30), _sums("b", 300, 300, teaching=30), _sums("c", 300, 300)])
    small = score_of([_sums("d", 450, 300, teaching=40)])
    assert big.OutputVolume > small.OutputVolume
    assert team_value(small, "OutputVolume") > team_value(big, "OutputVolume")
    assert team_value(small, "TeachingTime") == 40.0
    assert team_value(big, "TeachingTime") == 20.0
    assert team_value(small, "WorkSpeed") == small.WorkSpeed


def test_empty_team_scores_zero() -> None:
    empty = score_of([])
    assert empty.MemberCount == 0
    assert empty.OutputPerPerson == 0.0
    assert empty.WorkSpeed == 0.0


def test_rank_of_shares_ties_and_skips_the_next_rank() -> None:
    assert rank_of({"a": 10, "b": 30, "c": 30, "d": 5}) == {"b": 1, "c": 1, "a": 3, "d": 4}
    assert rank_of({}) == {}
