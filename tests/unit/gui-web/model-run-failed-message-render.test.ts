import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CustomMessage } from "../../../gui/web/src/components/chat/custom-message.jsx";

const LONG_PROVIDER_ERROR =
  'OpenAI API error (404): {"message":"Your organization must be verified to use this model.",' +
  '"type":"invalid_request_error","param":null,"code":"unverified_organization_with_a_long_tail"}';

describe("model run failed custom message rendering (issue #334)", () => {
  it("lets a long provider error body wrap inside the card at phone width", () => {
    const html = renderToStaticMarkup(
      React.createElement(CustomMessage, {
        customType: "opencandle-model-run-failed",
        content: [{ type: "text", text: LONG_PROVIDER_ERROR }],
        details: { reason: "model_unavailable" },
        onRetry: vi.fn(),
        onFixModelKey: vi.fn(),
      }),
    );

    expect(html).toContain("Model connection failed");
    // Unbroken JSON tokens must break rather than push past the card edge.
    const body = html.match(/<p class="([^"]*)">OpenAI API error/);
    expect(body?.[1].split(" ")).toContain("break-words");
  });
});
