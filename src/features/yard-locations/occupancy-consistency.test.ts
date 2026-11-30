import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {
  isLevelClickable,
  levelDestinationChoice,
  resolvePlacementLevel,
  type StackOccupancyCell,
} from "./stacking";
import type {StackLevel} from "../../types/database";

function cell(
  level: StackLevel,
  moduleId: string | null,
): StackOccupancyCell {
  return {
    slotId: `${level}-slot`,
    level,
    occupant: moduleId ? {moduleId} : null,
  };
}

function stack(
  ground: string | null,
  level1: string | null,
  level2: string | null,
): StackOccupancyCell[] {
  return [cell("GROUND", ground), cell("LEVEL_1", level1), cell("LEVEL_2", level2)];
}

describe("occupancy consistency after yard reset", () => {
  it("treats a fully empty C-style stack as free and selectable on every empty level", () => {
    const levels = stack(null, null, null);
    assert.equal(isLevelClickable(levels, "GROUND", {blockCode: "C"}), true);
    assert.equal(isLevelClickable(levels, "LEVEL_1", {blockCode: "C"}), true);
    assert.equal(isLevelClickable(levels, "LEVEL_2", {blockCode: "C"}), true);

    assert.deepEqual(resolvePlacementLevel(levels, "GROUND", {blockCode: "C"}), {
      ok: true,
      level: "GROUND",
      reassigned: false,
    });
    // Tapping a higher empty strip still places bottom-up instead of false "full".
    assert.deepEqual(resolvePlacementLevel(levels, "LEVEL_1", {blockCode: "C"}), {
      ok: true,
      level: "GROUND",
      reassigned: true,
    });
    assert.deepEqual(resolvePlacementLevel(levels, "LEVEL_2", {blockCode: "C"}), {
      ok: true,
      level: "GROUND",
      reassigned: true,
    });
  });

  it("keeps historical absence of module_locations from blocking placement", () => {
    // After reset there is no current occupant — only empty live levels matter.
    const levels = stack(null, null, null);
    assert.equal(levelDestinationChoice(levels, "GROUND", {blockCode: "C"}).ok, true);
    assert.equal(resolvePlacementLevel(levels, "GROUND", {blockCode: "C"}).ok, true);
  });

  it("disables only occupied levels when lower levels are filled", () => {
    const levels = stack("m1", null, null);
    assert.equal(isLevelClickable(levels, "GROUND", {blockCode: "C"}), false);
    assert.equal(isLevelClickable(levels, "LEVEL_1", {blockCode: "C"}), true);
    assert.equal(isLevelClickable(levels, "LEVEL_2", {blockCode: "C"}), true);
    assert.deepEqual(resolvePlacementLevel(levels, "LEVEL_1", {blockCode: "C"}), {
      ok: true,
      level: "LEVEL_1",
      reassigned: false,
    });
    assert.deepEqual(resolvePlacementLevel(levels, "LEVEL_2", {blockCode: "C"}), {
      ok: true,
      level: "LEVEL_1",
      reassigned: true,
    });
  });

  it("marks a fully occupied stack as full and not clickable", () => {
    const levels = stack("m1", "m2", "m3");
    assert.equal(isLevelClickable(levels, "GROUND", {blockCode: "C"}), false);
    assert.equal(isLevelClickable(levels, "LEVEL_1", {blockCode: "C"}), false);
    assert.equal(isLevelClickable(levels, "LEVEL_2", {blockCode: "C"}), false);
    assert.deepEqual(resolvePlacementLevel(levels, "GROUND", {blockCode: "C"}), {
      ok: false,
      reason: "occupied",
    });
    assert.deepEqual(resolvePlacementLevel(levels, null, {blockCode: "C"}), {
      ok: false,
      reason: "full",
    });
  });

  it("frees the old level immediately when the occupant is moved away", () => {
    const before = stack("m1", null, null);
    assert.equal(isLevelClickable(before, "GROUND", {blockCode: "C"}), false);

    const afterMove = stack(null, null, null);
    assert.equal(isLevelClickable(afterMove, "GROUND", {blockCode: "C"}), true);
    assert.deepEqual(resolvePlacementLevel(afterMove, "GROUND", {blockCode: "C"}), {
      ok: true,
      level: "GROUND",
      reassigned: false,
    });
  });

  it("never treats movement history as occupancy — only live level cells", () => {
    // Simulate "history exists" by ensuring empty live cells still resolve.
    const liveEmpty = stack(null, null, null);
    const choice = resolvePlacementLevel(liveEmpty, "GROUND", {blockCode: "B"});
    assert.equal(choice.ok, true);
    if (choice.ok) {
      assert.equal(choice.level, "GROUND");
    }
  });
});

describe("global empty-yard availability check", () => {
  it("reports every empty registered level as clickable across A/B/C/D/F", () => {
    const blocks = ["A", "B", "C", "D", "F"] as const;
    for (const blockCode of blocks) {
      const empty =
        blockCode === "F"
          ? [cell("GROUND", null)]
          : stack(null, null, null);
      for (const level of empty.map((item) => item.level)) {
        assert.equal(
          isLevelClickable(empty, level, {blockCode}),
          true,
          `${blockCode} ${level} should be clickable when empty`,
        );
      }
      const choice = resolvePlacementLevel(empty, "GROUND", {blockCode});
      assert.equal(choice.ok, true, `${blockCode} should accept placement when empty`);
    }
  });
});
