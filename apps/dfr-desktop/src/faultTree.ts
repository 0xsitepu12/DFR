import type { Criteria, CriterionState } from "./criteria";

/**
 * The flowchart as a decision tree over the criteria. It decides which boxes are reached,
 * which branch is taken and which outcome is the result; views only draw it.
 */

export type FlowState = "met" | "not-met" | "unknown";
/** "static": on a branch that was not taken, so the box is not evaluated. */
export type FlowElementState = FlowState | "static";
export type BranchChoice = "yes" | "no";

export type CauseKey =
  | "nsf"
  | "lightning"
  | "tree"
  | "brokenConductor"
  | "animal"
  | "usf"
  | "saggingConductor"
  | "flyingObject";

export const CAUSE_LABELS: Record<CauseKey, string> = {
  nsf: "NSF",
  lightning: "Petir",
  tree: "Pohon",
  brokenConductor: "Konduktor putus",
  animal: "Hewan",
  usf: "USF",
  saggingConductor: "Sagging konduktor",
  flyingObject: "Flying object",
};

/** The decision boxes, in flowchart order. */
export type DecisionKey =
  | "change"
  | "neutral"
  | "lightning"
  | "ripple"
  | "groundRise"
  | "brokenConductor"
  | "harmonics"
  | "loading";

function flowStateOf(state: CriterionState): FlowState {
  if (state === "yes") return "met";
  if (state === "no") return "not-met";
  return "unknown";
}

function allMet(states: FlowState[]): FlowState {
  if (states.includes("not-met")) return "not-met";
  if (states.includes("unknown")) return "unknown";
  return "met";
}

function anyMet(states: FlowState[]): FlowState {
  if (states.includes("met")) return "met";
  if (states.includes("unknown")) return "unknown";
  return "not-met";
}

/** Whether the Y or T branch of a decision is the one taken. */
export function branchState(condition: FlowState, choice: BranchChoice): FlowState {
  if (condition === "unknown") return "unknown";
  return (condition === "met") === (choice === "yes") ? "met" : "not-met";
}

/** A box or branch further down a path is only evaluated when the path leading to it is taken. */
export function stateAlongPath(path: FlowState, condition: FlowState): FlowElementState {
  if (path === "not-met") return "static";
  if (path === "unknown") return "unknown";
  return condition;
}

export interface FaultTree {
  decisions: Record<DecisionKey, FlowState>;
  /** Whether the route reaches each decision box. */
  reach: Record<DecisionKey, FlowState>;
  outcomes: Record<CauseKey, FlowState>;
  /** The flowchart's result; the paths are exclusive, so at most one outcome is met. */
  activeOutcome: CauseKey | null;
}

export function evaluateFaultTree(criteria: Criteria): FaultTree {
  const decisions: Record<DecisionKey, FlowState> = {
    change: flowStateOf(criteria.change.state),
    neutral: flowStateOf(criteria.neutral.state),
    // Manual confirmation: "Belum diisi" counts as not confirmed.
    lightning: criteria.lightning.state === "yes" ? "met" : "not-met",
    ripple: flowStateOf(criteria.ripple.state),
    groundRise: flowStateOf(criteria.groundRise.state),
    brokenConductor: flowStateOf(criteria.brokenConductor.state),
    harmonics: flowStateOf(criteria.harmonics.state),
    loading: flowStateOf(criteria.loading.state),
  };
  const yes = (key: DecisionKey) => branchState(decisions[key], "yes");
  const no = (key: DecisionKey) => branchState(decisions[key], "no");

  // Lightning and 3-phase ripple are parallel checks under "Terdapat IN?": either leads to
  // PETIR (lightning can occur without ripple); only both "T" continue to the ground checks.
  const neutral = yes("change");
  const lightningChecks = allMet([neutral, yes("neutral")]);
  const groundRise = allMet([lightningChecks, no("lightning"), no("ripple")]);
  const brokenConductor = allMet([groundRise, no("groundRise")]);
  const harmonics = allMet([brokenConductor, no("brokenConductor")]);
  const loading = allMet([neutral, no("neutral")]);
  const reach: Record<DecisionKey, FlowState> = {
    change: "met",
    neutral,
    lightning: lightningChecks,
    ripple: lightningChecks,
    groundRise,
    brokenConductor,
    harmonics,
    loading,
  };

  const outcomes: Record<CauseKey, FlowState> = {
    nsf: no("change"),
    lightning: anyMet([
      allMet([lightningChecks, yes("lightning")]),
      allMet([lightningChecks, yes("ripple")]),
    ]),
    tree: allMet([groundRise, yes("groundRise")]),
    brokenConductor: allMet([brokenConductor, yes("brokenConductor")]),
    animal: allMet([harmonics, yes("harmonics")]),
    usf: allMet([harmonics, no("harmonics")]),
    saggingConductor: allMet([loading, yes("loading")]),
    flyingObject: allMet([loading, no("loading")]),
  };
  const activeOutcome =
    (Object.keys(outcomes) as CauseKey[]).find((key) => outcomes[key] === "met") ?? null;

  return { decisions, reach, outcomes, activeOutcome };
}
