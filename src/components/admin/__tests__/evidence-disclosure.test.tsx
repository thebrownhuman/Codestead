import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { EvidenceDisclosure } from "../evidence-disclosure";

function toggle(details: HTMLDetailsElement, open: boolean) {
  details.open = open;
  fireEvent(details, new Event("toggle"));
}

it("builds the body only after the panel is opened, and keeps it when closed again", () => {
  const body = vi.fn(() => <pre>{JSON.stringify({ evidence: "stored" })}</pre>);
  const { rerender } = render(<EvidenceDisclosure summary="Evidence">{body}</EvidenceDisclosure>);
  rerender(<EvidenceDisclosure summary="Evidence">{body}</EvidenceDisclosure>);
  expect(screen.getByText("Evidence")).toBeVisible();
  expect(body).not.toHaveBeenCalled();

  const details = screen.getByText("Evidence").closest("details")!;
  toggle(details, true);
  expect(screen.getByText('{"evidence":"stored"}')).toBeVisible();

  toggle(details, false);
  expect(details).toContainElement(screen.getByText('{"evidence":"stored"}'));
});
