import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { useSettings, useTranslation } from "@getpaseo/plugin/client";
import {
  Loading,
  SettingsCard,
  SettingsSection,
  SettingsSwitch,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { sessionArchiveSettings } from "../shared/settings.js";
import { sessionArchiveMessages } from "./translations.js";

function createThemedStyles(theme: PluginTheme) {
  return StyleSheet.create({
    commandBlock: {
      paddingHorizontal: 16,
      paddingVertical: 12,
      gap: 10,
      borderTopWidth: 1,
      borderTopColor: theme.colors.border,
    },
    rowTitle: {
      fontSize: 14,
      fontWeight: "500",
      lineHeight: 20,
      color: theme.colors.foreground,
    },
    rowHint: {
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.foregroundMuted,
    },
    inputFrame: {
      borderWidth: 1,
      borderRadius: 8,
      overflow: "hidden",
      borderColor: theme.colors.border,
      backgroundColor: theme.colors.surface0,
    },
    input: {
      minHeight: 88,
      paddingHorizontal: 12,
      paddingVertical: 8,
      fontSize: 13,
      lineHeight: 19,
      color: theme.colors.foreground,
    },
    errorText: {
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.statusDanger,
    },
    primaryButton: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.accent,
    },
    primaryButtonDisabled: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.accent,
      opacity: 0.5,
    },
    primaryButtonLabel: {
      fontSize: 13,
      fontWeight: "500",
      color: theme.colors.accentForeground,
    },
    secondaryButton: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.surface1,
      borderColor: theme.colors.border,
      borderWidth: 1,
    },
    secondaryButtonDisabled: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.surface1,
      borderColor: theme.colors.border,
      borderWidth: 1,
      opacity: 0.5,
    },
    secondaryButtonLabel: {
      fontSize: 13,
      fontWeight: "500",
      color: theme.colors.foreground,
    },
  });
}

export function SessionArchiveSettingsScreen({ theme }: PluginSurfaceProps): ReactElement {
  const { t } = useTranslation(sessionArchiveMessages);
  const toast = useToast();
  const settings = useSettings(sessionArchiveSettings);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const [commandDraft, setCommandDraft] = useState("");
  const [draftDirty, setDraftDirty] = useState(false);

  const savedCommand = settings.status === "ready" ? settings.values.archiveCommand : null;

  useEffect(() => {
    if (savedCommand !== null && !draftDirty) {
      setCommandDraft(savedCommand);
    }
  }, [draftDirty, savedCommand]);

  const handleToggleAutoArchive = useCallback(
    async (autoArchiveAfterCleanup: boolean) => {
      if (settings.status !== "ready") return;
      const saved = await settings.save(
        {
          ...settings.values,
          autoArchiveAfterCleanup,
        },
        settings.revision,
      );
      if (!saved) {
        toast.error(settings.saveError ?? t("settings.saveFailed"));
      }
    },
    [settings, t, toast],
  );

  const handleToggleSwitch = useCallback(
    (value: boolean) => {
      void handleToggleAutoArchive(value);
    },
    [handleToggleAutoArchive],
  );

  const handleCommandChange = useCallback((text: string) => {
    setCommandDraft(text);
    setDraftDirty(true);
  }, []);

  const handleSaveCommand = useCallback(async () => {
    if (settings.status !== "ready") return;
    const trimmed = commandDraft.trim();
    if (!trimmed) {
      toast.error(t("settings.emptyError"));
      return;
    }
    const saved = await settings.save(
      {
        ...settings.values,
        archiveCommand: trimmed,
      },
      settings.revision,
    );
    if (saved) {
      setCommandDraft(trimmed);
      setDraftDirty(false);
      toast.show(t("settings.savedToast"), { variant: "success" });
    } else {
      toast.error(settings.saveError ?? t("settings.saveFailed"));
    }
  }, [commandDraft, settings, t, toast]);

  const handleSavePress = useCallback(() => {
    void handleSaveCommand();
  }, [handleSaveCommand]);

  const handleReset = useCallback(async () => {
    const resetOk = await settings.reset();
    if (resetOk) {
      setDraftDirty(false);
      toast.show(t("settings.resetToast"), { variant: "success" });
    } else {
      toast.error(settings.saveError ?? t("settings.saveFailed"));
    }
  }, [settings, t, toast]);

  const handleResetPress = useCallback(() => {
    void handleReset();
  }, [handleReset]);

  const handleReload = useCallback(() => {
    setDraftDirty(false);
    void settings.reload();
  }, [settings]);

  if (settings.status === "loading") {
    return <Loading />;
  }

  if (settings.status === "error") {
    return (
      <SettingsSection title={t("settings.sectionTitle")}>
        <SettingsCard>
          <View style={styles.stateBlock}>
            <Text style={themed.errorText}>{settings.error}</Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                onPress={handleReload}
                style={themed.secondaryButton}
              >
                <Text style={themed.secondaryButtonLabel}>{t("settings.retryAction")}</Text>
              </Pressable>
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>
    );
  }

  if (settings.status === "invalid") {
    return (
      <SettingsSection title={t("settings.sectionTitle")}>
        <SettingsCard>
          <View style={styles.stateBlock}>
            <Text style={themed.errorText}>{t("settings.invalidSettings")}</Text>
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                disabled={settings.saving}
                onPress={handleResetPress}
                style={settings.saving ? themed.primaryButtonDisabled : themed.primaryButton}
              >
                <Text style={themed.primaryButtonLabel}>{t("settings.resetAction")}</Text>
              </Pressable>
            </View>
          </View>
        </SettingsCard>
      </SettingsSection>
    );
  }

  const saveDisabled = !draftDirty || settings.saving;

  return (
    <SettingsSection title={t("settings.sectionTitle")}>
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.autoArchiveLabel")}
          hint={t("settings.autoArchiveHint")}
          value={settings.values.autoArchiveAfterCleanup}
          onValueChange={handleToggleSwitch}
          disabled={settings.saving}
        />
        <View style={themed.commandBlock}>
          <View style={styles.commandHeader}>
            <Text style={themed.rowTitle}>{t("settings.commandLabel")}</Text>
            <Text style={themed.rowHint}>{t("settings.commandHint")}</Text>
          </View>
          <View style={themed.inputFrame}>
            <TextInput
              testID="settings-archive-command-input"
              accessibilityLabel={t("settings.commandLabel")}
              multiline
              textAlignVertical="top"
              value={commandDraft}
              onChangeText={handleCommandChange}
              placeholder={t("settings.commandPlaceholder")}
              placeholderTextColor={theme.colors.foregroundMuted}
              style={themed.input}
            />
          </View>
          {settings.saveError ? <Text style={themed.errorText}>{settings.saveError}</Text> : null}
          <View style={styles.actions}>
            <Pressable
              accessibilityRole="button"
              disabled={saveDisabled}
              onPress={handleSavePress}
              style={saveDisabled ? themed.primaryButtonDisabled : themed.primaryButton}
              testID="settings-archive-command-save"
            >
              <Text style={themed.primaryButtonLabel}>{t("settings.saveAction")}</Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              disabled={settings.saving}
              onPress={handleResetPress}
              style={settings.saving ? themed.secondaryButtonDisabled : themed.secondaryButton}
              testID="settings-archive-command-reset"
            >
              <Text style={themed.secondaryButtonLabel}>{t("settings.resetAction")}</Text>
            </Pressable>
          </View>
        </View>
      </SettingsCard>
    </SettingsSection>
  );
}

const styles = StyleSheet.create({
  stateBlock: {
    padding: 16,
    gap: 12,
  },
  commandHeader: {
    gap: 2,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});
