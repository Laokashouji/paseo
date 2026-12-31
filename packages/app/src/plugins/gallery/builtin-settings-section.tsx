import { router } from "expo-router";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsSection } from "@/components/settings";
import { useInstalledPlugins } from "@/plugins/registry";
import type { InstalledPlugin } from "@/plugins/types";
import { readyHosts, type PluginAcrossHosts, type PluginHost } from "./plugin-hosts";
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

/** Each settings page spans all hosts, so link to it once using the first host that offers it. */
export function builtinSettingsPlugins(
  hosts: readonly PluginHost[],
  configuredPlugins: readonly PluginAcrossHosts[],
  runtimePlugins: readonly InstalledPlugin[],
  query: string,
): InstalledPlugin[] {
  const shownIds = new Set(configuredPlugins.map((plugin) => plugin.id));
  const normalized = query.trim().toLowerCase();
  const builtins: InstalledPlugin[] = [];
  for (const { serverId } of readyHosts(hosts)) {
    for (const plugin of runtimePlugins) {
      if (plugin.serverId !== serverId || plugin.settingsScreens.length === 0) continue;
      if (shownIds.has(plugin.id)) continue;
      if (
        normalized &&
        !`${plugin.id}\n${resolveBuiltinTitle(plugin)}`.toLowerCase().includes(normalized)
      )
        continue;
      shownIds.add(plugin.id);
      builtins.push(plugin);
    }
  }
  return builtins;
}

/** Built-in plugins that contribute settings screens, surfaced in Settings → Plugins. */
export function BuiltinPluginSettingsSection({
  hosts,
  configuredPlugins,
  query,
}: {
  hosts: readonly PluginHost[];
  configuredPlugins: readonly PluginAcrossHosts[];
  query: string;
}) {
  const { t } = useTranslation();
  const runtimePlugins = useInstalledPlugins();
  const builtins = useMemo(
    () => builtinSettingsPlugins(hosts, configuredPlugins, runtimePlugins, query),
    [hosts, configuredPlugins, runtimePlugins, query],
  );

  if (builtins.length === 0) return null;

  return (
    <SettingsSection title={t("settings.plugins.gallery.sections.builtin")}>
      <SettingsCard testID="plugin-builtin-list">
        {builtins.map((plugin) => (
          <BuiltinPluginRow key={plugin.id} serverId={plugin.serverId} plugin={plugin} />
        ))}
      </SettingsCard>
    </SettingsSection>
  );
}
