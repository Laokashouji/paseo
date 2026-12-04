import { router } from "expo-router";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { PluginListItem } from "@getpaseo/protocol/messages";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { useInstalledPlugins } from "@/plugins/registry";
import type { InstalledPlugin } from "@/plugins/types";
import { PluginRow } from "./plugin-row";
import { buildPluginPageRoute } from "./routes";

function resolveBuiltinTitle(plugin: InstalledPlugin): string {
  const firstScreen = plugin.settingsScreens[0];
  if (!firstScreen) return plugin.id;
  return plugin.i18n.resolve(firstScreen.title, plugin.locale);
}

function BuiltinPluginRow({ serverId, plugin }: { serverId: string; plugin: InstalledPlugin }) {
  const title = resolveBuiltinTitle(plugin);
  const open = useCallback(
    () => router.push(buildPluginPageRoute(serverId, plugin.id)),
    [plugin.id, serverId],
  );
  return (
    <PluginRow
      name={title}
      meta={title === plugin.id ? undefined : plugin.id}
      onPress={open}
      accessibilityLabel={title}
      testID={`plugin-builtin-row-${plugin.id}`}
    />
  );
}

/** Built-in plugins that contribute settings screens, surfaced in Settings → Plugins. */
export function BuiltinPluginSettingsSection({
  serverId,
  configuredPlugins,
  query,
}: {
  serverId: string;
  configuredPlugins: readonly PluginListItem[];
  query: string;
}) {
  const { t } = useTranslation();
  const runtimePlugins = useInstalledPlugins();
  const configuredIds = useMemo(
    () => new Set(configuredPlugins.map((plugin) => plugin.id)),
    [configuredPlugins],
  );
  const builtins = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return runtimePlugins.filter((plugin) => {
      if (plugin.serverId !== serverId) return false;
      if (configuredIds.has(plugin.id)) return false;
      if (plugin.settingsScreens.length === 0) return false;
      if (!normalized) return true;
      const title = resolveBuiltinTitle(plugin);
      return `${plugin.id}\n${title}`.toLowerCase().includes(normalized);
    });
  }, [configuredIds, query, runtimePlugins, serverId]);

  if (builtins.length === 0) return null;

  return (
    <SettingsSection title={t("settings.plugins.gallery.sections.builtin")}>
      <SettingsCard testID="plugin-builtin-list">
        {builtins.map((plugin) => (
          <BuiltinPluginRow key={plugin.id} serverId={serverId} plugin={plugin} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
