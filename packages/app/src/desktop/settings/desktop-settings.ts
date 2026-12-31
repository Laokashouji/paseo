import { useCallback, useEffect, useSyncExternalStore } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocalQuery } from "@/data/query";
import { getIsElectron } from "@/constants/platform";
import { listenToDesktopEvent } from "@/desktop/electron/events";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import {
  useDesktopIpcErrorReporter,
  useDesktopIpcQueryErrorToast,
} from "@/desktop/hooks/desktop-ipc-error";
import type { ReleaseChannel } from "@/hooks/use-settings";
import { i18n } from "@/i18n/i18next";

const DESKTOP_SETTINGS_QUERY_KEY = ["desktop-settings"] as const;
const DESKTOP_SETTINGS_CHANGED_EVENT = "desktop-settings-changed";

export const DEFAULT_DESKTOP_ZOOM_FACTOR = 1;
export const MIN_DESKTOP_ZOOM_FACTOR = 0.75;
export const MAX_DESKTOP_ZOOM_FACTOR = 2;
export const DESKTOP_ZOOM_FACTORS = [0.75, 0.85, 0.9, 1, 1.1, 1.25, 1.4, 1.5, 1.75, 2] as const;

const ZOOM_STEP_EPSILON = 0.001;

export type DesktopUpdateMode = "automatic" | "notify" | "off";

export interface DesktopSettings {
  releaseChannel: ReleaseChannel;
  updates: {
    mode: DesktopUpdateMode;
  };
  notifications: {
    playSound: boolean;
  };
  daemon: {
    manageBuiltInDaemon: boolean;
    keepRunningAfterQuit: boolean;
  };
  display: {
    zoomFactor: number;
  };
}

export interface DesktopSettingsPatch {
  releaseChannel?: ReleaseChannel;
  updates?: Partial<DesktopSettings["updates"]>;
  notifications?: Partial<DesktopSettings["notifications"]>;
  daemon?: Partial<DesktopSettings["daemon"]>;
  display?: Partial<DesktopSettings["display"]>;
}

export const DEFAULT_DESKTOP_SETTINGS: DesktopSettings = {
  releaseChannel: "stable",
  updates: {
    mode: "automatic",
  },
  notifications: {
    playSound: true,
  },
  daemon: {
    manageBuiltInDaemon: true,
    keepRunningAfterQuit: false,
  },
  display: {
    zoomFactor: DEFAULT_DESKTOP_ZOOM_FACTOR,
  },
};

export function clampDesktopZoomFactor(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_DESKTOP_ZOOM_FACTOR;
  }
  const clamped = Math.min(MAX_DESKTOP_ZOOM_FACTOR, Math.max(MIN_DESKTOP_ZOOM_FACTOR, value));
  return Math.round(clamped * 100) / 100;
}

export function stepDesktopZoomFactor(current: number, direction: "in" | "out"): number {
  const normalized = clampDesktopZoomFactor(current);
  if (direction === "in") {
    for (const step of DESKTOP_ZOOM_FACTORS) {
      if (step > normalized + ZOOM_STEP_EPSILON) {
        return step;
      }
    }
    return MAX_DESKTOP_ZOOM_FACTOR;
  }

  for (let index = DESKTOP_ZOOM_FACTORS.length - 1; index >= 0; index -= 1) {
    const step = DESKTOP_ZOOM_FACTORS[index];
    if (step !== undefined && step < normalized - ZOOM_STEP_EPSILON) {
      return step;
    }
  }
  return MIN_DESKTOP_ZOOM_FACTOR;
}

export function formatDesktopZoomPercent(zoomFactor: number): string {
  return `${Math.round(clampDesktopZoomFactor(zoomFactor) * 100)}%`;
}

// Lightweight external store so providers mounted above ToastProvider (such as
// WindowChromeProvider) can subscribe to zoomFactor without invoking useToast.
let desktopZoomFactorSnapshot = DEFAULT_DESKTOP_ZOOM_FACTOR;
const zoomFactorListeners = new Set<() => void>();

function setDesktopZoomFactorSnapshot(next: number): void {
  const clamped = clampDesktopZoomFactor(next);
  if (clamped === desktopZoomFactorSnapshot) {
    return;
  }
  desktopZoomFactorSnapshot = clamped;
  for (const listener of zoomFactorListeners) {
    listener();
  }
}

function subscribeDesktopZoomFactor(listener: () => void): () => void {
  zoomFactorListeners.add(listener);
  return () => {
    zoomFactorListeners.delete(listener);
  };
}

function getDesktopZoomFactorSnapshot(): number {
  return desktopZoomFactorSnapshot;
}

export function useDesktopZoomFactor(): number {
  return useSyncExternalStore(
    subscribeDesktopZoomFactor,
    getDesktopZoomFactorSnapshot,
    () => DEFAULT_DESKTOP_ZOOM_FACTOR,
  );
}

export function useSyncDesktopSettingsEvents(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    if (!getIsElectron()) {
      return;
    }
    let active = true;
    let unlisten: (() => void) | null = null;

    void (async () => {
      try {
        const dispose = await listenToDesktopEvent<unknown>(
          DESKTOP_SETTINGS_CHANGED_EVENT,
          (payload) => {
            if (!active) {
              return;
            }
            const next = parseDesktopSettings(payload);
            setDesktopZoomFactorSnapshot(next.display.zoomFactor);
            queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, next);
          },
        );
        if (active) {
          unlisten = dispose;
        } else {
          dispose();
        }
      } catch (error) {
        console.warn("[DesktopSettings] Failed to subscribe to settings updates", error);
      }
    })();

    return () => {
      active = false;
      unlisten?.();
    };
  }, [queryClient]);
}

export function useDesktopSettings(): {
  settings: DesktopSettings;
  isLoading: boolean;
  isSaving: boolean;
  error: unknown;
  updateSettings: (updates: DesktopSettingsPatch) => Promise<void>;
} {
  const queryClient = useQueryClient();
  const reportError = useDesktopIpcErrorReporter();
  const {
    data,
    isPending,
    error: loadError,
  } = useLocalQuery<DesktopSettings, Error>({
    queryKey: DESKTOP_SETTINGS_QUERY_KEY,
    queryFn: loadDesktopSettings,
    dataShape: "value",
    staleTimeMs: "untilInvalidated",
    refetchOnMount: false,
    gcTime: Infinity,
    retry: false,
  });
  useDesktopIpcQueryErrorToast({
    error: loadError,
    message: i18n.t("desktop.settings.loadFailed"),
    logLabel: "[DesktopSettings] Failed to load settings",
  });

  const { mutateAsync: saveDesktopSettings, isPending: isSaving } = useMutation<
    DesktopSettings,
    Error,
    DesktopSettingsPatch,
    DesktopSettingsMutationContext
  >({
    mutationFn: updatePersistedDesktopSettings,
    onMutate: (updates) => {
      const previous =
        queryClient.getQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY) ??
        DEFAULT_DESKTOP_SETTINGS;
      const optimistic = mergeDesktopSettings(previous, updates);
      setDesktopZoomFactorSnapshot(optimistic.display.zoomFactor);
      queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, optimistic);
      return { previous };
    },
    onSuccess: (persisted) => {
      setDesktopZoomFactorSnapshot(persisted.display.zoomFactor);
      queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, persisted);
    },
    onError: (saveError, _updates, context) => {
      if (context) {
        setDesktopZoomFactorSnapshot(context.previous.display.zoomFactor);
        queryClient.setQueryData<DesktopSettings>(DESKTOP_SETTINGS_QUERY_KEY, context.previous);
      }
      reportError({
        error: saveError,
        message: i18n.t("desktop.settings.saveFailed"),
        logLabel: "[DesktopSettings] Failed to save settings",
      });
    },
  });

  const updateSettings = useCallback(
    async (updates: DesktopSettingsPatch) => {
      if (!getIsElectron()) {
        return;
      }

      await saveDesktopSettings(updates);
    },
    [saveDesktopSettings],
  );

  return {
    settings: data ?? DEFAULT_DESKTOP_SETTINGS,
    isLoading: isPending,
    isSaving,
    error: loadError ?? null,
    updateSettings,
  };
}

interface DesktopSettingsMutationContext {
  previous: DesktopSettings;
}

export async function loadDesktopSettings(): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  const parsed = parseDesktopSettings(await invokeDesktopCommand<unknown>("get_desktop_settings"));
  setDesktopZoomFactorSnapshot(parsed.display.zoomFactor);
  return parsed;
}

export async function updatePersistedDesktopSettings(
  updates: DesktopSettingsPatch,
): Promise<DesktopSettings> {
  if (!getIsElectron()) {
    return DEFAULT_DESKTOP_SETTINGS;
  }
  const parsed = parseDesktopSettings(
    await invokeDesktopCommand<unknown>("patch_desktop_settings", normalizePatch(updates)),
  );
  setDesktopZoomFactorSnapshot(parsed.display.zoomFactor);
  return parsed;
}

export async function migrateLegacyDesktopSettings(input: {
  manageBuiltInDaemon?: boolean;
  releaseChannel?: ReleaseChannel;
}): Promise<void> {
  if (!getIsElectron()) {
    return;
  }
  await invokeDesktopCommand("migrate_legacy_desktop_settings", input);
}

function parseUpdateMode(value: unknown): DesktopUpdateMode {
  if (value === "automatic" || value === "notify" || value === "off") {
    return value;
  }
  return DEFAULT_DESKTOP_SETTINGS.updates.mode;
}

export function parseDesktopSettings(raw: unknown): DesktopSettings {
  const record = isRecord(raw) ? raw : {};
  const updates = isRecord(record.updates) ? record.updates : {};
  const notifications = isRecord(record.notifications) ? record.notifications : {};
  const daemon = isRecord(record.daemon) ? record.daemon : {};
  const display = isRecord(record.display) ? record.display : {};

  return {
    releaseChannel: record.releaseChannel === "nightly" ? "nightly" : "stable",
    updates: {
      mode: parseUpdateMode(updates.mode),
    },
    notifications: {
      playSound:
        typeof notifications.playSound === "boolean"
          ? notifications.playSound
          : DEFAULT_DESKTOP_SETTINGS.notifications.playSound,
    },
    daemon: {
      manageBuiltInDaemon:
        typeof daemon.manageBuiltInDaemon === "boolean"
          ? daemon.manageBuiltInDaemon
          : DEFAULT_DESKTOP_SETTINGS.daemon.manageBuiltInDaemon,
      keepRunningAfterQuit:
        typeof daemon.keepRunningAfterQuit === "boolean"
          ? daemon.keepRunningAfterQuit
          : DEFAULT_DESKTOP_SETTINGS.daemon.keepRunningAfterQuit,
    },
    display: {
      zoomFactor:
        typeof display.zoomFactor === "number" && Number.isFinite(display.zoomFactor)
          ? clampDesktopZoomFactor(display.zoomFactor)
          : DEFAULT_DESKTOP_SETTINGS.display.zoomFactor,
    },
  };
}

function mergeDesktopSettings(
  current: DesktopSettings,
  updates: DesktopSettingsPatch,
): DesktopSettings {
  const nextZoom =
    updates.display?.zoomFactor !== undefined
      ? clampDesktopZoomFactor(updates.display.zoomFactor)
      : current.display.zoomFactor;
  return {
    releaseChannel: updates.releaseChannel ?? current.releaseChannel,
    updates: {
      ...current.updates,
      ...updates.updates,
    },
    notifications: {
      ...current.notifications,
      ...updates.notifications,
    },
    daemon: {
      ...current.daemon,
      ...updates.daemon,
    },
    display: {
      ...current.display,
      ...updates.display,
      zoomFactor: nextZoom,
    },
  };
}

function normalizePatch(updates: DesktopSettingsPatch): Record<string, unknown> {
  return {
    ...(updates.releaseChannel ? { releaseChannel: updates.releaseChannel } : {}),
    ...(updates.updates ? { updates: updates.updates } : {}),
    ...(updates.notifications ? { notifications: updates.notifications } : {}),
    ...(updates.daemon ? { daemon: updates.daemon } : {}),
    ...(updates.display ? { display: updates.display } : {}),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
