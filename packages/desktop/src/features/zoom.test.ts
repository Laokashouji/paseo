import { describe, expect, it, vi } from "vitest";
import { DEFAULT_DESKTOP_SETTINGS, type DesktopSettings } from "../settings/desktop-settings.js";
import {
  DEFAULT_DESKTOP_ZOOM_FACTOR,
  DESKTOP_SETTINGS_CHANGED_EVENT,
  MAX_DESKTOP_ZOOM_FACTOR,
  MIN_DESKTOP_ZOOM_FACTOR,
  clampDesktopZoomFactor,
  coerceDesktopZoomFactor,
  createDesktopZoomController,
  stepDesktopZoomFactor,
  type ZoomableWindow,
} from "./zoom.js";

function createFakeWindow(destroyed = false): ZoomableWindow & {
  zoomHistory: number[];
  events: Array<{ channel: string; payload: unknown }>;
} {
  const zoomHistory: number[] = [];
  const events: Array<{ channel: string; payload: unknown }> = [];
  return {
    zoomHistory,
    events,
    isDestroyed: () => destroyed,
    webContents: {
      isDestroyed: () => destroyed,
      setZoomFactor: (factor) => {
        zoomHistory.push(factor);
      },
      send: (channel, payload) => {
        events.push({ channel, payload });
      },
    },
  };
}

describe("desktop zoom helpers", () => {
  it("clamps and rounds zoom factors into the supported range", () => {
    expect(clampDesktopZoomFactor(1)).toBe(1);
    expect(clampDesktopZoomFactor(0.1)).toBe(MIN_DESKTOP_ZOOM_FACTOR);
    expect(clampDesktopZoomFactor(5)).toBe(MAX_DESKTOP_ZOOM_FACTOR);
    expect(clampDesktopZoomFactor(1.256)).toBe(1.26);
    expect(clampDesktopZoomFactor(Number.NaN)).toBe(DEFAULT_DESKTOP_ZOOM_FACTOR);
    expect(coerceDesktopZoomFactor("1.25")).toBeNull();
    expect(coerceDesktopZoomFactor(1.4)).toBe(1.4);
  });

  it("steps cleanly up and down across preset zoom levels", () => {
    expect(stepDesktopZoomFactor(1, "in")).toBe(1.1);
    expect(stepDesktopZoomFactor(1.1, "in")).toBe(1.25);
    expect(stepDesktopZoomFactor(1.25, "in")).toBe(1.4);
    expect(stepDesktopZoomFactor(2, "in")).toBe(2);

    expect(stepDesktopZoomFactor(1, "out")).toBe(0.9);
    expect(stepDesktopZoomFactor(0.9, "out")).toBe(0.85);
    expect(stepDesktopZoomFactor(0.75, "out")).toBe(0.75);
  });

  it("persists step/reset changes, updates all live windows, and broadcasts settings", async () => {
    let stored: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      display: { zoomFactor: 1 },
    };
    const settingsStore = {
      get: vi.fn(async () => stored),
      patch: vi.fn(async (patch: unknown) => {
        const display = (patch as { display?: { zoomFactor?: number } }).display;
        stored = {
          ...stored,
          display: {
            zoomFactor: clampDesktopZoomFactor(display?.zoomFactor ?? stored.display.zoomFactor),
          },
        };
        return stored;
      }),
    };

    const primary = createFakeWindow(false);
    const secondary = createFakeWindow(false);
    const destroyed = createFakeWindow(true);
    const controller = createDesktopZoomController({
      settingsStore,
      getAllWindows: () => [primary, secondary, destroyed],
    });

    await expect(controller.step("in")).resolves.toBe(1.1);
    expect(controller.getCurrentZoomFactor()).toBe(1.1);
    expect(primary.zoomHistory).toEqual([1.1]);
    expect(secondary.zoomHistory).toEqual([1.1]);
    expect(destroyed.zoomHistory).toEqual([]);
    expect(primary.events).toEqual([{ channel: DESKTOP_SETTINGS_CHANGED_EVENT, payload: stored }]);

    await expect(controller.reset()).resolves.toBe(1);
    expect(primary.zoomHistory).toEqual([1.1, 1]);
    expect(secondary.zoomHistory).toEqual([1.1, 1]);
  });

  it("hydrates saved zoom factor and applies it synchronously to newly created windows", async () => {
    const stored: DesktopSettings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      display: { zoomFactor: 1.4 },
    };
    const controller = createDesktopZoomController({
      settingsStore: {
        get: vi.fn(async () => stored),
        patch: vi.fn(async () => stored),
      },
      getAllWindows: () => [],
    });

    await expect(controller.hydrate()).resolves.toBe(1.4);
    const win = createFakeWindow(false);
    controller.applyToWindow(win);
    expect(win.zoomHistory).toEqual([1.4]);
  });
});
