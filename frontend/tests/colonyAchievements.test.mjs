import test from "node:test";
import assert from "node:assert/strict";
import { formatMetric, nestScores, roomBoard, teamBoard, teamFigure } from "../src/colony/achievementView.ts";

const score = (fields = {}) => ({
  MemberCount: 2,
  OutputVolume: 600,
  OutputPerPerson: 300,
  WorkSpeed: 125.4,
  EducationEfficiency: 0,
  TeachingTime: 90,
  TeachingPerPerson: 45,
  ...fields,
});
const ranking = (entries, hidden = 0) => ({ Entries: entries, Hidden: hidden });
const byMetric = (r) => ({ OutputVolume: r, WorkSpeed: r, EducationEfficiency: r, TeachingTime: r });
const ranks = (n) => ({ OutputVolume: n, WorkSpeed: n, EducationEfficiency: n, TeachingTime: n });

const data = {
  YearMonth: "2026-11",
  PeriodMonths: 1,
  People: [
    { UserId: "a", Values: { OutputVolume: 480, WorkSpeed: 120, EducationEfficiency: 0, TeachingTime: 30 }, Ranks: ranks(1) },
    { UserId: "b", Values: { OutputVolume: null, WorkSpeed: null, EducationEfficiency: null, TeachingTime: null }, Ranks: ranks(null) },
  ],
  Teams: [
    {
      TeamId: "t2",
      Score: score({ OutputPerPerson: 200 }),
      Ranks: ranks(2),
      Members: byMetric(ranking([{ UserId: "a", Rank: 1, Value: 480 }], 1)),
    },
    { TeamId: "empty", Score: score({ MemberCount: 0 }), Ranks: ranks(null), Members: byMetric(ranking([])) },
    { TeamId: "t1", Score: score(), Ranks: ranks(1), Members: byMetric(ranking([])) },
  ],
  RankedTeamCount: 2,
  Company: score(),
  Everyone: byMetric(ranking([{ UserId: "a", Rank: 1, Value: 480 }], 1)),
};

test("metric values read the way the ranking screen counts them", () => {
  assert.equal(formatMetric("OutputVolume", 90), "1.5MH");
  assert.equal(formatMetric("WorkSpeed", 125.4), "125");
  assert.equal(formatMetric("TeachingTime", 45), "45分");
});

test("teams show output and teaching per person with the total beside it", () => {
  assert.deepEqual(teamFigure("OutputVolume", score()), { main: "5MH/人", sub: "合計 10MH · 2人" });
  assert.deepEqual(teamFigure("TeachingTime", score()), { main: "45分/人", sub: "合計 90分 · 2人" });
  assert.equal(teamFigure("WorkSpeed", score()).main, "125");
});

test("team board puts ranked teams first and empty rooms last", () => {
  assert.deepEqual(
    teamBoard(data, "OutputVolume").map((r) => [r.id, r.rank]),
    [
      ["t1", 1],
      ["t2", 2],
      ["empty", null],
    ],
  );
});

test("room board falls back to the whole company and counts hidden people", () => {
  const inRoom = roomBoard(data, "OutputVolume", "t2");
  assert.deepEqual(inRoom.rows, [{ id: "a", rank: 1, main: "8MH" }]);
  assert.equal(inRoom.hidden, 1);
  assert.equal(inRoom.whole, false);
  assert.equal(roomBoard(data, "OutputVolume", null).whole, true);
  assert.equal(roomBoard(data, "OutputVolume", "nowhere").whole, true);
});

test("nest scores leave out hidden people and empty rooms", () => {
  const s = nestScores(data, "OutputVolume");
  assert.deepEqual(s.ants.get("a"), { rank: 1, text: "8MH" });
  assert.equal(s.ants.has("b"), false);
  assert.equal(s.rooms.has("empty"), false);
  assert.equal(s.rooms.get("t2").text, "3.3MH/人");
  assert.equal(s.inRoom.get("t2").get("a"), 1);
});
