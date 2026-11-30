import type { DesktopSettings, DesktopSettingsStore } from "../settings/desktop-settings.js";

export const DEFAULT_DESKTOP_ZOOM_FACTOR = 1;
export const MIN_DESKTOP_ZOOM_FACTOR = 0.75;
export const MAX_DESKTOP_ZOOM_FACTOR = 2;

export const DESKTOP_ZOOM_STEPS = [0.75, 0.85, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2] as const;

export const DESKTOP_SETTINGS_CHANGED_EVENT = "paseo:event:desktop-settings-changed";

const STEP_EPSILON = 0.001;

export function clampDesktopZoomFactor(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DESKTOP_ZOOM_FACTOR;
  }
  const clamped = Math.min(MAX_DESKTOP_ZOOM_FACTOR, Math.max(MIN_DESKTOP_ZOOM_FACTOR, value));
  return Math.round(clamped * 100) / 100;
}

export function coerceDesktopZoomFactor(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return clampDesktopZoomFactor(value);
}

export function stepDesktopZoomFactor(current: number, direction: "in" | "out"): number {
  const normalized = clampDesktopZoomFactor(current);
  if (direction === "in") {
    for (const step of DESKTOP_ZOOM_STEPS) {
      if (step > normalized + STEP_EPSILON) {
        return step;
      }
    }
    return MAX_DESKTOP_ZOOM_FACTOR;
  }

  for (let index = DESKTOP_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    const step = DESKTOP_ZOOM_STEPS[index];
    if (step !== undefined && step < normalized - STEP_EPSILON) {
      return step;
    }
  }
  return MIN_DESKTOP_ZOOM_FACTOR;
}

export interface ZoomableWindow {
  isDestroyed(): boolean;
  webContents: {
    isDestroyed(): boolean;
    setZoomFactor(factor: number): void;
    send(channel: string, payload: unknown): void;
  };
}

export function applyZoomFactorToWindow(win: ZoomableWindow, zoomFactor: number): void {
  if (win.isDestroyed() || win.webContents.isDestroyed()) {
    return;
  }
  win.webContents.setZoomFactor(clampDesktopZoomFactor(zoomFactor));
}

export function applyZoomFactorToWindows(
  windows: readonly ZoomableWindow[],
  zoomFactor: number,
): void {
  const clamped = clampDesktopZoomFactor(zoomFactor);
  for (const win of windows) {
    applyZoomFactorToWindow(win, clamped);
  }
}

export function broadcastDesktopSettings(
  windows: readonly ZoomableWindow[],
  settings: DesktopSettings,
): void {
  for (const win of windows) {
    if (win.isDestroyed() || win.webContents.isDestroyed()) {
      continue;
    }
    win.webContents.send(DESKTOP_SETTINGS_CHANGED_EVENT, settings);
  }
}

export interface DesktopZoomController {
  getCurrentZoomFactor(): number;
  hydrate(): Promise<number>;
  applyToWindow(win: ZoomableWindow): void;
  syncFromSettings(settings: DesktopSettings): void;
  step(direction: "in" | "out"): Promise<number>;
  reset(): Promise<number>;
}

export function createDesktopZoomController(input: {
  settingsStore: Pick<DesktopSettingsStore, "get" | "patch">;
  getAllWindows: () => readonly ZoomableWindow[];
}): DesktopZoomController {
  // Keep an in-memory copy so `dom-ready` / `did-finish-load` can apply zoom
  // synchronously before first paint without waiting for disk reads.
  let currentZoomFactor = DEFAULT_DESKTOP_ZOOM_FACTOR;

  function applyAndBroadcast(settings: DesktopSettings): number {
    currentZoomFactor = clampDesktopZoomFactor(settings.display.zoomFactor);
    const windows = input.getAllWindows();
    applyZoomFactorToWindows(windows, currentZoomFactor);
    broadcastDesktopSettings(windows, settings);
    return currentZoomFactor;
  }

  return {
    getCurrentZoomFactor(): number {
      return currentZoomFactor;
    },

    async hydrate(): Promise<number> {
      try {
        const settings = await input.settingsStore.get();
        currentZoomFactor = clampDesktopZoomFactor(settings.display.zoomFactor);
      } catch {
        currentZoomFactor = DEFAULT_DESKTOP_ZOOM_FACTOR;
      }
      return currentZoomFactor;
    },

    applyToWindow(win: ZoomableWindow): void {
      applyZoomFactorToWindow(win, currentZoomFactor);
    },

    syncFromSettings(settings: DesktopSettings): void {
      applyAndBroadcast(settings);
    },

    async step(direction: "in" | "out"): Promise<number> {
      const current = await input.settingsStore.get();
      const nextZoomFactor = stepDesktopZoomFactor(current.display.zoomFactor, direction);
      const saved = await input.settingsStore.patch({
        display: { zoomFactor: nextZoomFactor },
      });
      return applyAndBroadcast(saved);
    },

    async reset(): Promise<number> {
      const saved = await input.settingsStore.patch({
        display: { zoomFactor: DEFAULT_DESKTOP_ZOOM_FACTOR },
      });
      return applyAndBroadcast(saved);
    },
  };
}
