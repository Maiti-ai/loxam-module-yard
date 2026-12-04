import assert from "node:assert/strict";
import {describe, it} from "node:test";
import {dispatchFlowKindFromLocation} from "./location-status";
import {
  canOfferRegularYardMove,
  isYardDepartureBlock,
  levelsAfterYardDeparture,
  normalizeZaaknummer,
  shouldShowYardDepartureAction,
} from "./yard-departure";
import {destinationChoice, firstFreeLevel} from "@/features/yard-locations/stacking";

describe("Vertrek werf (zone A)", () => {
  it("shows Vertrek werf only when module is in block A", () => {
    assert.equal(dispatchFlowKindFromLocation("A"), "yard_departure");
    assert.equal(dispatchFlowKindFromLocation("A", "PLACED"), "yard_departure");
    assert.equal(dispatchFlowKindFromLocation("A", "ASSIGNED"), "yard_departure");
    assert.equal(dispatchFlowKindFromLocation("A", "RETURNED"), "yard_departure");
    assert.equal(shouldShowYardDepartureAction("yard_departure", "A"), true);
    assert.equal(shouldShowYardDepartureAction("returned", "A"), true);
    assert.equal(isYardDepartureBlock("A"), true);
    assert.equal(isYardDepartureBlock("a"), true);
  });

  it("does not show Vertrek werf for modules in B/C/D/F", () => {
    assert.notEqual(dispatchFlowKindFromLocation("B"), "yard_departure");
    assert.notEqual(dispatchFlowKindFromLocation("C"), "yard_departure");
    assert.notEqual(dispatchFlowKindFromLocation("D"), "yard_departure");
    assert.notEqual(dispatchFlowKindFromLocation("F"), "yard_departure");
    assert.equal(shouldShowYardDepartureAction("to_production", "C"), false);
    assert.equal(shouldShowYardDepartureAction("ready_for_dispatch", "F"), false);
    assert.equal(isYardDepartureBlock("B"), false);
  });

  it("hides regular yard move for modules in A", () => {
    assert.equal(canOfferRegularYardMove("yard_departure", "A"), false);
    assert.equal(canOfferRegularYardMove("none", "A"), false);
    assert.equal(canOfferRegularYardMove("none", "C"), true);
    assert.equal(canOfferRegularYardMove("returned", "D"), true);
    assert.equal(canOfferRegularYardMove("to_production", "C"), false);
  });

  it("rejects empty zaaknummer after trim", () => {
    assert.equal(normalizeZaaknummer(""), null);
    assert.equal(normalizeZaaknummer("   "), null);
    assert.equal(normalizeZaaknummer("\t\n"), null);
  });

  it("preserves case and trims zaaknummer", () => {
    assert.equal(normalizeZaaknummer("  26-0008  "), "26-0008");
    assert.equal(normalizeZaaknummer("AbC-12"), "AbC-12");
  });

  it("routes shipped modules to on-rent return flow", () => {
    assert.equal(dispatchFlowKindFromLocation(null, "SHIPPED"), "on_rent");
    assert.equal(dispatchFlowKindFromLocation("A", "SHIPPED"), "on_rent");
    assert.equal(shouldShowYardDepartureAction("on_rent", null), false);
  });

  it("frees the A stack level immediately after departure occupancy clear", () => {
    const moduleId = "mod-a-full";
    const full = [
      {slotId: "s0", level: "GROUND" as const, occupant: {moduleId: "other-ground"}},
      {slotId: "s1", level: "LEVEL_1" as const, occupant: {moduleId}},
      {slotId: "s2", level: "LEVEL_2" as const, occupant: {moduleId: "other-top"}},
    ];
    assert.deepEqual(destinationChoice(full, {blockCode: "A"}), {ok: false, reason: "full"});
    assert.equal(firstFreeLevel(full, {blockCode: "A"}), null);

    // Only the departed module leaves; remaining occupants stay.
    // With a gap at LEVEL_1 this stack is inconsistent for new placement —
    // so model a sole GROUND occupant departing from a full-looking single cell.
    const sole = [
      {slotId: "s0", level: "GROUND" as const, occupant: {moduleId}},
      {slotId: "s1", level: "LEVEL_1" as const, occupant: null},
      {slotId: "s2", level: "LEVEL_2" as const, occupant: null},
    ];
    assert.equal(firstFreeLevel(sole, {blockCode: "A"}), "LEVEL_1");
    const freed = levelsAfterYardDeparture(sole, moduleId);
    assert.equal(freed[0]?.occupant, null);
    assert.deepEqual(destinationChoice(freed, {blockCode: "A"}), {ok: true, level: "GROUND"});
    assert.equal(firstFreeLevel(freed, {blockCode: "A"}), "GROUND");
  });

  it("makes a previously full A position selectable again after top module leaves", () => {
    const departing = "mod-top";
    const full = [
      {slotId: "s0", level: "GROUND" as const, occupant: {moduleId: "mod-bottom"}},
      {slotId: "s1", level: "LEVEL_1" as const, occupant: {moduleId: "mod-mid"}},
      {slotId: "s2", level: "LEVEL_2" as const, occupant: {moduleId: departing}},
    ];
    assert.deepEqual(destinationChoice(full, {blockCode: "A"}), {ok: false, reason: "full"});
    const freed = levelsAfterYardDeparture(full, departing);
    assert.equal(freed[2]?.occupant, null);
    assert.deepEqual(destinationChoice(freed, {blockCode: "A"}), {ok: true, level: "LEVEL_2"});
    assert.equal(firstFreeLevel(freed, {blockCode: "A"}), "LEVEL_2");
  });
});
