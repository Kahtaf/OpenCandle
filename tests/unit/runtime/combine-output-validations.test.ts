import { describe, expect, it } from "vitest";
import {
  combineOutputValidations,
  type PromptOutputValidation,
  type PromptValidationContext,
} from "../../../src/runtime/prompt-step.js";

const CONTEXT: PromptValidationContext = {
  stepType: "answer",
  currentEvidence: [],
  priorEvidence: [],
};

function contract(
  name: string,
  failsOn: string,
  extra: Partial<PromptOutputValidation> = {},
): PromptOutputValidation {
  return {
    validate: (text) => (text.includes(failsOn) ? [`${name} error`] : []),
    repairPrompt: (errors) => `${name} repair: ${errors.join(", ")}`,
    ...extra,
  };
}

describe("combineOutputValidations", () => {
  it("combines each contract's errors and repairs each with only its own errors", () => {
    const combined = combineOutputValidations(contract("sizing", "A"), contract("record", "B"));
    expect(combined.validate("A B", CONTEXT)).toEqual(["sizing error", "record error"]);
    expect(combined.repairPrompt(["sizing error", "record error"], CONTEXT)).toBe(
      "sizing repair: sizing error\n\nrecord repair: record error",
    );
    expect(combined.validate("B", CONTEXT)).toEqual(["record error"]);
    expect(combined.repairPrompt(["record error"], CONTEXT)).toBe("record repair: record error");
  });

  it("passes an error the last validation did not raise to every contract", () => {
    const combined = combineOutputValidations(contract("sizing", "A"), contract("record", "B"));
    expect(combined.repairPrompt(["outside error"], CONTEXT)).toBe(
      "sizing repair: outside error\n\nrecord repair: outside error",
    );
  });

  it("discloses a gap only when every failing contract discloses one", () => {
    const combined = combineOutputValidations(
      contract("sizing", "A", { evidenceGap: () => "sizing gap." }),
      contract("record", "B"),
    );
    combined.validate("A", CONTEXT);
    expect(combined.evidenceGap?.(CONTEXT, "A")).toBe("sizing gap.");
    combined.validate("A B", CONTEXT);
    expect(combined.evidenceGap?.(CONTEXT, "A B")).toBeUndefined();
    combined.validate("clean", CONTEXT);
    expect(combined.evidenceGap?.(CONTEXT, "clean")).toBeUndefined();
  });

  it("takes the record from the first contract that builds one", () => {
    const combined = combineOutputValidations(
      contract("sizing", "A"),
      contract("record", "B", {
        record: (text) => ({ customType: "opencandle-test", data: { text } }),
      }),
    );
    expect(combined.record?.("clean", CONTEXT)).toEqual({
      customType: "opencandle-test",
      data: { text: "clean" },
    });
    expect(
      combineOutputValidations(contract("sizing", "A")).record?.("clean", CONTEXT),
    ).toBeUndefined();
  });

  it("takes the notice from the first contract that owes one", () => {
    const notice = { customType: "Test notice", text: "Owed." };
    const combined = combineOutputValidations(
      contract("sizing", "A"),
      contract("record", "B", { notice: () => notice }),
    );
    expect(combined.notice?.("clean", CONTEXT)).toEqual(notice);
    expect(
      combineOutputValidations(contract("sizing", "A")).notice?.("clean", CONTEXT),
    ).toBeUndefined();
  });
});
