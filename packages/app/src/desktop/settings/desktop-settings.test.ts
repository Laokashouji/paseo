import { describe, expect, it } from "vitest";
import {
  DEFAULT_DESKTOP_SETTINGS,
  DEFAULT_DESKTOP_ZOOM_FACTOR,
  MAX_DESKTOP_ZOOM_FACTOR,
  MIN_DESKTOP_ZOOM_FACTOR,
  clampDesktopZoomFactor,
  formatDesktopZoomPercent,
  parseDesktopSettings,
  stepDesktopZoomFactor,
} from "./desktop-settings";

describe("desktop settings zoom helpers", () => {
  it("clamps and formats desktop zoom factors", () => {
    expect(clampDesktopZoomFactor(0.5)).toBe(MIN_DESKTOP_ZOOM_FACTOR);
    expect(clampDesktopZoomFactor(3)).toBe(MAX_DESKTOP_ZOOM_FACTOR);
    expect(clampDesktopZoomFactor(Number.NaN)).toBe(DEFAULT_DESKTOP_ZOOM_FACTOR);
    expect(formatDesktopZoomPercent(1)).toBe("100%");
    expect(formatDesktopZoomPercent(1.25)).toBe("125%");
    expect(formatDesktopZoomPercent(1.4)).toBe("140%");
  });

  it("steps through zoom presets up and down", () => {
    expect(stepDesktopZoomFactor(1, "in")).toBe(1.1);
    expect(stepDesktopZoomFactor(1.1, "in")).toBe(1.25);
    expect(stepDesktopZoomFactor(2, "in")).toBe(2);
    expect(stepDesktopZoomFactor(1, "out")).toBe(0.9);
    expect(stepDesktopZoomFactor(0.75, "out")).toBe(0.75);
  });

  it("parses display.zoomFactor with safe fallback and clamping", () => {
    expect(parseDesktopSettings({})).toEqual(DEFAULT_DESKTOP_SETTINGS);
    expect(parseDesktopSettings({ display: { zoomFactor: 1.5 } }).display.zoomFactor).toBe(1.5);
    expect(parseDesktopSettings({ display: { zoomFactor: 10 } }).display.zoomFactor).toBe(2);
    expect(parseDesktopSettings({ display: { zoomFactor: "bad" } }).display.zoomFactor).toBe(1);
  });
});
