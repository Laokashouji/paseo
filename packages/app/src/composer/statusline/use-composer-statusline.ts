import { useCallback, useMemo } from "react";
import { useAppSettings } from "@/hooks/use-settings";
import { useInstalledPlugins } from "@/plugins/registry";
import { groupPluginComposerStatusItems } from "@/plugins/composer-status-items";
import {
  DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
  moveComposerStatusLineItem,
  resolveComposerStatusLineItems,
  setComposerStatusLineItemLine,
  setComposerStatusLineItemVisible,
  type ComposerStatusLineLines,
  type ComposerStatusLinePreferences,
  type ComposerStatusLineRow,
  type ResolvedComposerStatusLineItem,
} from "./model";

export interface UseComposerStatusLineResult {
  preferences: ComposerStatusLinePreferences;
  items: ResolvedComposerStatusLineItem[];
  setEnabled: (enabled: boolean) => void;
  setLines: (lines: ComposerStatusLineLines) => void;
  setHideToolbarContextRing: (hideToolbarContextRing: boolean) => void;
  setHideTrackDiffPill: (hideTrackDiffPill: boolean) => void;
  setItemVisible: (key: string, visible: boolean) => void;
  setItemLine: (key: string, line: ComposerStatusLineRow) => void;
  moveItem: (key: string, direction: "up" | "down") => void;
  resetDefaults: () => void;
}

export function useComposerStatusLine(): UseComposerStatusLineResult {
  const { settings, updateSettings } = useAppSettings();
  const preferences = settings.composerStatusLine ?? DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES;
  const installedPlugins = useInstalledPlugins();

  const pluginGroups = useMemo(
    () => groupPluginComposerStatusItems(installedPlugins),
    [installedPlugins],
  );

  const items = useMemo(
    () =>
      resolveComposerStatusLineItems({
        pluginGroups,
        preferences: preferences.items,
      }),
    [pluginGroups, preferences.items],
  );

  const updateStatusLine = useCallback(
    (patch: Partial<ComposerStatusLinePreferences>) => {
      void updateSettings((current) => ({
        composerStatusLine: {
          ...(current.composerStatusLine ?? DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES),
          ...patch,
        },
      }));
    },
    [updateSettings],
  );

  const setEnabled = useCallback(
    (enabled: boolean) => updateStatusLine({ enabled }),
    [updateStatusLine],
  );
  const setLines = useCallback(
    (lines: ComposerStatusLineLines) => updateStatusLine({ lines }),
    [updateStatusLine],
  );
  const setHideToolbarContextRing = useCallback(
    (hideToolbarContextRing: boolean) => updateStatusLine({ hideToolbarContextRing }),
    [updateStatusLine],
  );
  const setHideTrackDiffPill = useCallback(
    (hideTrackDiffPill: boolean) => updateStatusLine({ hideTrackDiffPill }),
    [updateStatusLine],
  );

  const setItemVisible = useCallback(
    (key: string, visible: boolean) => {
      void updateSettings((current) => {
        const currentPref = current.composerStatusLine ?? DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES;
        const resolved = resolveComposerStatusLineItems({
          pluginGroups,
          preferences: currentPref.items,
        });
        return {
          composerStatusLine: {
            ...currentPref,
            items: setComposerStatusLineItemVisible({
              items: resolved,
              key,
              visible,
              previous: currentPref.items,
            }),
          },
        };
      });
    },
    [pluginGroups, updateSettings],
  );

  const setItemLine = useCallback(
    (key: string, line: ComposerStatusLineRow) => {
      void updateSettings((current) => {
        const currentPref = current.composerStatusLine ?? DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES;
        const resolved = resolveComposerStatusLineItems({
          pluginGroups,
          preferences: currentPref.items,
        });
        return {
          composerStatusLine: {
            ...currentPref,
            items: setComposerStatusLineItemLine({
              items: resolved,
              key,
              line,
              previous: currentPref.items,
            }),
          },
        };
      });
    },
    [pluginGroups, updateSettings],
  );

  const moveItem = useCallback(
    (key: string, direction: "up" | "down") => {
      void updateSettings((current) => {
        const currentPref = current.composerStatusLine ?? DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES;
        const resolved = resolveComposerStatusLineItems({
          pluginGroups,
          preferences: currentPref.items,
        });
        return {
          composerStatusLine: {
            ...currentPref,
            items: moveComposerStatusLineItem({
              items: resolved,
              key,
              direction,
              previous: currentPref.items,
            }),
          },
        };
      });
    },
    [pluginGroups, updateSettings],
  );

  const resetDefaults = useCallback(() => {
    void updateSettings({ composerStatusLine: DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES });
  }, [updateSettings]);

  return {
    preferences,
    items,
    setEnabled,
    setLines,
    setHideToolbarContextRing,
    setHideTrackDiffPill,
    setItemVisible,
    setItemLine,
    moveItem,
    resetDefaults,
  };
}
