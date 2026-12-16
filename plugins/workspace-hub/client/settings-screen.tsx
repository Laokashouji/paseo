import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { getSummaryModelOptionsRpc } from "../shared/rpc.js";
import type { SummaryModelOption } from "../shared/schema.js";
import { SUMMARY_MODEL_METADATA, workspaceHubSettings } from "../shared/settings.js";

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

const FALLBACK_MODEL_OPTIONS: SummaryModelOption[] = [
  { value: SUMMARY_MODEL_METADATA, label: "跟随 Paseo 元数据模型（默认）" },
];

export function HubSettingsScreen({ theme }: PluginSurfaceProps): ReactElement {
  const toast = useToast();
  const settings = useSettings(workspaceHubSettings);
  const getModelOptions = useRpc(getSummaryModelOptionsRpc);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const [metadataModelLabel, setMetadataModelLabel] = useState("");
  const [modelOptions, setModelOptions] = useState<SummaryModelOption[]>(FALLBACK_MODEL_OPTIONS);

  useEffect(() => {
    let mounted = true;
    const load = async () => {
      try {
        const res = await getModelOptions({});
        if (!mounted) return;
        setMetadataModelLabel(res.metadataModelLabel);
        if (res.options.length > 0) {
          setModelOptions(res.options);
        }
      } catch {
        // 保留默认下拉项
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [getModelOptions]);

  const savePatch = useCallback(
    (
      patch: Partial<{
        promptInjectionEnabled: boolean;
        autoSummaryEnabled: boolean;
        summaryModel: string;
      }>,
    ) => {
      if (settings.status !== "ready") return;
      const run = async () => {
        const ok = await settings.save(
          {
            ...settings.values,
            ...patch,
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

  const handleTogglePromptInjection = useCallback(
    (value: boolean) => savePatch({ promptInjectionEnabled: value }),
    [savePatch],
  );
  const handleToggleAutoSummary = useCallback(
    (value: boolean) => savePatch({ autoSummaryEnabled: value }),
    [savePatch],
  );
  const handleChangeSummaryModel = useCallback(
    (value: string) => savePatch({ summaryModel: value }),
    [savePatch],
  );

  const handleRetryOrReset = useCallback(() => {
    if (settings.status === "invalid") {
      void settings.reset();
    } else {
      void settings.reload();
    }
  }, [settings]);

  const selectOptions = useMemo(() => {
    if (settings.status !== "ready") return modelOptions;
    const current = settings.values.summaryModel;
    if (!current || modelOptions.some((opt) => opt.value === current)) return modelOptions;
    return [...modelOptions, { value: current, label: current }];
  }, [modelOptions, settings]);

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

  const modelHint = metadataModelLabel
    ? `当前 Paseo 元数据模型：${metadataModelLabel}；仅在任务发生变更时低频调用生成简洁概览。`
    : "默认跟随 Paseo 元数据模型；仅在任务发生变更时低频调用生成简洁概览。";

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
        <SettingsSwitch
          label="自动更新工作区概览"
          hint="任务新建、拉入、完成或归档时自动归纳并刷新当前工作区的简洁概览（不每轮运行，也不充当对话传话）。"
          value={settings.values.autoSummaryEnabled}
          onValueChange={handleToggleAutoSummary}
          disabled={settings.saving}
        />
        <SettingsSelect
          label="概览生成模型"
          hint={modelHint}
          value={settings.values.summaryModel || SUMMARY_MODEL_METADATA}
          options={selectOptions}
          onValueChange={handleChangeSummaryModel}
          disabled={settings.saving || !settings.values.autoSummaryEnabled}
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
