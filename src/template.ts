import type { PlanboardFile } from "./types.js";

// The sheets a game project actually needs. Every column is technical -- there is
// nowhere here to write an essay, on purpose.
export const defaultTemplate = (projectName: string): PlanboardFile => ({
  version: 1,
  project: projectName,
  sheets: [
    {
      id: "features",
      name: "Features",
      columns: [
        { id: "f1", name: "Feature", type: "text", w: 220 },
        { id: "f2", name: "System", type: "text", w: 160 },
        {
          id: "f3",
          name: "State",
          type: "select",
          w: 110,
          options: ["idea", "spec'd", "building", "live", "dead"],
        },
        { id: "f4", name: "Blocked by", type: "ref", ref: "features", w: 200 },
        { id: "f5", name: "Note", type: "text", w: 260 },
      ],
      rows: [],
    },
    {
      id: "characters",
      name: "Characters",
      columns: [
        { id: "c1", name: "Character", type: "text", w: 180 },
        { id: "c2", name: "Art", type: "select", w: 100, options: ["none", "partial", "done"] },
        { id: "c3", name: "Events", type: "select", w: 100, options: ["none", "partial", "done"] },
        {
          id: "c4",
          name: "Schedule",
          type: "select",
          w: 100,
          options: ["none", "partial", "done"],
        },
        { id: "c5", name: "Voice", type: "select", w: 100, options: ["none", "partial", "done"] },
        {
          id: "c6",
          name: "State",
          type: "select",
          w: 110,
          options: ["idea", "building", "playable", "done"],
        },
        { id: "c7", name: "Note", type: "text", w: 240 },
      ],
      rows: [],
    },
    {
      id: "interactions",
      name: "Interactions",
      columns: [
        { id: "i1", name: "Character", type: "ref", ref: "characters", w: 150 },
        { id: "i2", name: "Action", type: "text", w: 150 },
        { id: "i3", name: "Requires", type: "text", w: 110 },
        { id: "i4", name: "Art", type: "check", w: 60 },
        { id: "i5", name: "Text", type: "check", w: 60 },
        {
          id: "i6",
          name: "State",
          type: "select",
          w: 110,
          options: ["idea", "building", "live", "broken"],
        },
        { id: "i7", name: "Note", type: "text", w: 240 },
      ],
      rows: [],
    },
    {
      id: "guards",
      name: "Level guards",
      columns: [
        { id: "g1", name: "Where", type: "text", w: 200 },
        { id: "g2", name: "Choice", type: "text", w: 180 },
        { id: "g3", name: "Condition", type: "text", w: 160 },
        { id: "g4", name: "State", type: "select", w: 110, options: ["planned", "wired", "live"] },
      ],
      rows: [],
    },
    {
      id: "schedules",
      name: "Schedules",
      columns: [
        { id: "s1", name: "Character", type: "ref", ref: "characters", w: 150 },
        { id: "s2", name: "Day", type: "select", w: 110, options: ["weekday", "weekend"] },
        { id: "s3", name: "Morning", type: "text", w: 140 },
        { id: "s4", name: "Noon", type: "text", w: 140 },
        { id: "s5", name: "Afternoon", type: "text", w: 140 },
        { id: "s6", name: "Evening", type: "text", w: 140 },
        { id: "s7", name: "Night", type: "text", w: 140 },
      ],
      rows: [],
    },
    {
      id: "bugs",
      name: "Bugs",
      columns: [
        { id: "b1", name: "What", type: "text", w: 280 },
        { id: "b2", name: "Where", type: "text", w: 200 },
        {
          id: "b3",
          name: "Severity",
          type: "select",
          w: 110,
          options: ["crash", "wrong", "ugly", "nit"],
        },
        { id: "b4", name: "State", type: "select", w: 110, options: ["open", "fixing", "fixed"] },
      ],
      rows: [],
    },
  ],
});
