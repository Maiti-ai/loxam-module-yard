import type {DispatchFlowKind} from "./location-status";

export const YARD_DEPARTURE_BLOCK = "A";
export const MINIMAL_DOSSIER_PLACEHOLDER = "n.v.t.";

/** Trim zaaknummer; preserve case; reject empty. */
export function normalizeZaaknummer(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isYardDepartureBlock(blockCode: string | null | undefined): boolean {
  return blockCode?.trim().toUpperCase() === YARD_DEPARTURE_BLOCK;
}

/** Zone A modules only offer Vertrek werf — no regular yard move. */
export function canOfferRegularYardMove(
  flowKind: DispatchFlowKind,
  blockCode?: string | null,
): boolean {
  if (isYardDepartureBlock(blockCode) || flowKind === "yard_departure") {
    return false;
  }
  return flowKind === "none" || flowKind === "returned";
}

export function shouldShowYardDepartureAction(
  flowKind: DispatchFlowKind,
  blockCode?: string | null,
): boolean {
  return flowKind === "yard_departure" || isYardDepartureBlock(blockCode);
}

/**
 * After Vertrek werf clears module_locations, the freed A cell must be
 * selectable again. Models removing the departing occupant from a stack.
 */
export function levelsAfterYardDeparture<
  T extends {level: string; occupant: {moduleId: string} | null},
>(levels: T[], departedModuleId: string): T[] {
  return levels.map((cell) =>
    cell.occupant?.moduleId === departedModuleId ? {...cell, occupant: null} : cell,
  );
}
