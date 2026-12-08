import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LandingPage } from "../landing-page";

describe("landing hero actions", () => {
  it("never sends signed-out visitors to the auth-gated /learn page from the hero", () => {
    render(<LandingPage />);
    expect(screen.queryByRole("link", { name: /learner demo/i })).toBeNull();
    const tour = screen.getByRole("link", { name: /See how it works/ });
    expect(tour).toHaveAttribute("href", "#how-it-works");
    expect(screen.getByRole("link", { name: /Join the private beta/ })).toHaveAttribute("href", "/request-access");
  });
});
