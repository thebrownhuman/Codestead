import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LandingPage } from "../landing-page";

describe("landing hero actions", () => {
  it("sends signed-out visitors to request access instead of the auth-gated /learn demo", () => {
    render(<LandingPage />);
    const demo = screen.getByRole("link", { name: /Explore the learner demo/ });
    expect(demo).toHaveAttribute("href", "/request-access");
  });
});
