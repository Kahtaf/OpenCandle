import { describe, expect, it } from "vitest";
import { isSessionMenuLongPressPointer } from "../../../gui/web/src/components/chat/history-item.jsx";

describe("mobile navigation affordances", () => {
  it("limits long press to touch and pen", () => {
    expect(isSessionMenuLongPressPointer("touch")).toBe(true);
    expect(isSessionMenuLongPressPointer("pen")).toBe(true);
    expect(isSessionMenuLongPressPointer("mouse")).toBe(false);
  });
});
