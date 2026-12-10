import { registerEvalSuite } from "../eval-suite.js";
import { RISK_DISCLOSURE_CASES } from "./risk-disclosure-cases.js";

registerEvalSuite("Risk Disclosure Evals (Always-tier)", RISK_DISCLOSURE_CASES, { threshold: 1.0 });
