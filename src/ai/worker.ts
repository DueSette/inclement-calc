// Runs the AI prediction off the page's main thread: it can take a second or two when the AI rolls many
// random numbers (the page stays usable meanwhile).

import { predictTurn, type TurnPrediction } from "./main.ts";
import { buildState, type Scenario } from "./scenario.ts";

export interface AiRequest {
  id: number;
  scenario: Scenario;
  /** The AI battler to predict: 1 = opponent A, 3 = opponent B (doubles). */
  aiBattler: number;
}
export type AiResponse = { id: number; ok: true; prediction: TurnPrediction } | { id: number; ok: false; error: string };

self.onmessage = (e: MessageEvent<AiRequest>) => {
  const { id, scenario, aiBattler } = e.data;
  let msg: AiResponse;
  try {
    msg = { id, ok: true, prediction: predictTurn(() => buildState(scenario), aiBattler) };
  } catch (err) {
    msg = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  (self as unknown as Worker).postMessage(msg);
};
