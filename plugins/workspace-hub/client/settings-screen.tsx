import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { workspaceHubSettings } from "../shared/settings.js";

function createThemedStyles(theme: PluginTheme) {
  return StyleSheet.create({
    errorText: {
      color: theme.colors.statusDanger,
      fontSize: 13,
    },
    secondaryBtn: {
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface1,
    },
    secondaryBtnText: {
      color: theme.colors.foreground,
      fontSize: 13,
      fontWeight: "500",
    },
  });
}

export function HubSettingsScreen({ theme }: PluginSurfaceProps): ReactElement {
  const toast = useToast();
  const settings = useSettings(workspaceHubSettings);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const handleTogglePromptInjection = useCallback(
    (value: boolean) => {
      if (settings.status !== "ready") return;
      const run = async () => {
        const ok = await settings.save(
          {
            ...settings.values,
            promptInjectionEnabled: value,
          },
          settings.revision,
        );
        if (!ok) {
          toast.error(settings.saveError ?? "保存设置失败");
        }
      };
      void run();
    },
    [settings, toast],
  );

  const handleRetryOrReset = useCallback(() => {
    if (settings.status === "invalid") {
      void settings.reset();
    } else {
      void settings.reload();
    }
  }, [settings]);

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <SettingsSection title="任务协同">
        <SettingsCard>
          <View style={styles.stateBlock}>
            <Text style={themed.errorText}>
              {settings.status === "error" ? settings.error : "配置格式无效，可重置为默认值。"}
            </Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={handleRetryOrReset}
                style={themed.secondaryBtn}
              >
                <Text style={themed.secondaryBtnText}>
                  {settings.status === "invalid" ? "重置默认配置" : "重试"}
                </Text>
              </Pressable>
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>
    );
  }

  return (
    <SettingsSection title="任务协同">
      <SettingsCard>
        <SettingsSwitch
          label="跨对话增量同步"
          hint="在开启任务协同的工作空间内，发送消息时若任务进展有变更，静默向对话注入极简增量摘要（未变更不注入，不影响上下文缓存）。"
          value={settings.values.promptInjectionEnabled}
          onValueChange={handleTogglePromptInjection}
          disabled={settings.saving}
        />
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  stateBlock: {
    padding: 16,
    gap: 12,
  },
  actions: {
    flexDirection: "row",
    gap: 8,
  },
});
