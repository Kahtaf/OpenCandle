import { registerEvalSuite } from "../eval-suite.js";
import { multiTurnCases } from "./multi-turn-cases.js";

registerEvalSuite("Workflow and Ask-User Answer Evals", multiTurnCases, {
  threshold: 0.7,
  timeout: 600_000,
});
