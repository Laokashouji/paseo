import { describe, expect, it } from "vitest";
import {
  resolveBottomOverlayTailInset,
  resolveLiveAuxiliaryBottomOverlayInset,
  STREAM_CONTENT_PADDING_BOTTOM,
} from "./bottom-overlay-inset";

describe("resolveBottomOverlayTailInset", () => {
  it("adds only the space missing after existing footer clearance", () => {
    expect(
      resolveBottomOverlayTailInset({
        requiredTailClearance: 56,
        existingTailSpacing: 24,
      }),
    ).toBe(32);
  });

  it("reserves the full overlay and clearance when the tail has no spacing", () => {
    expect(
      resolveBottomOverlayTailInset({
        requiredTailClearance: 56,
        existingTailSpacing: 0,
      }),
    ).toBe(56);
  });
});

describe("resolveLiveAuxiliaryBottomOverlayInset", () => {
  it("drops extra overlay inset below idle recap when no track pills are visible", () => {
    expect(
      resolveLiveAuxiliaryBottomOverlayInset({
        hasTurnFooter: true,
        hasPendingPermissions: false,
        hasIdleRecap: true,
        turnFooterBottomSpacing: 32,
        bottomOverlayTailClearance: 62,
        idleRecapBottomOverlayTailClearance: 0,
      }),
    ).toBe(0);
  });

  it("accounts for scroll container bottom padding when idle recap clears visible track pills", () => {
    expect(
      resolveLiveAuxiliaryBottomOverlayInset({
        hasTurnFooter: true,
        hasPendingPermissions: false,
        hasIdleRecap: true,
        turnFooterBottomSpacing: 32,
        bottomOverlayTailClearance: 62,
        idleRecapBottomOverlayTailClearance: 54,
      }),
    ).toBe(54 - STREAM_CONTENT_PADDING_BOTTOM);
  });

  it("falls back to bottomOverlayTailClearance minus scroll padding when idleRecap clearance is omitted", () => {
    expect(
      resolveLiveAuxiliaryBottomOverlayInset({
        hasTurnFooter: true,
        hasPendingPermissions: false,
        hasIdleRecap: true,
        turnFooterBottomSpacing: 32,
        bottomOverlayTailClearance: 62,
      }),
    ).toBe(62 - STREAM_CONTENT_PADDING_BOTTOM);
  });

  it("keeps standard clearance when pending permissions sit below idle recap", () => {
    expect(
      resolveLiveAuxiliaryBottomOverlayInset({
        hasTurnFooter: true,
        hasPendingPermissions: true,
        hasIdleRecap: true,
        turnFooterBottomSpacing: 32,
        bottomOverlayTailClearance: 62,
        idleRecapBottomOverlayTailClearance: 0,
      }),
    ).toBe(62);
  });

  it("preserves turn footer tail spacing when idle recap is absent", () => {
    expect(
      resolveLiveAuxiliaryBottomOverlayInset({
        hasTurnFooter: true,
        hasPendingPermissions: false,
        hasIdleRecap: false,
        turnFooterBottomSpacing: 32,
        bottomOverlayTailClearance: 62,
        idleRecapBottomOverlayTailClearance: 0,
      }),
    ).toBe(30);
  });
});
