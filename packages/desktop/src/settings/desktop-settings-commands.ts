import type { DesktopSettings, DesktopSettingsStore } from "./desktop-settings.js";

export interface DesktopCommandContext {
  senderWebContentsId?: number;
}

export type DesktopCommandHandler = (
  args?: Record<string, unknown>,
  context?: DesktopCommandContext,
) => unknown;

export function createDesktopSettingsCommandHandlers({
  settingsStore,
  onSettingsChanged,
}: {
  settingsStore: DesktopSettingsStore;
  onSettingsChanged?: (settings: DesktopSettings) => void;
}): Record<string, DesktopCommandHandler> {
  return {
    get_desktop_settings: () => settingsStore.get(),
    patch_desktop_settings: async (args) => {
      const next = await settingsStore.patch(args);
      onSettingsChanged?.(next);
      return next;
    },
    migrate_legacy_desktop_settings: (args) => settingsStore.migrateLegacyRendererSettings(args),
  };
}
