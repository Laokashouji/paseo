import { defineTranslations } from "@getpaseo/plugin/client";

export const sessionArchiveMessages = defineTranslations({
  resources: {
    en: {
      pluginTitle: "Session Archive",
      settingsTitle: "Session Archive Settings",
      tooltipIdle: "Ask AI to archive this conversation",
      tooltipQueued: "Archive command queued · click to cancel",
      tooltipRunning: "Running archive cleanup…",
      tooltipPendingArchive: "Cleanup done, archiving after this turn…",
      cancelQueueTitle: "Cancel queued archive?",
      cancelQueueMessage: "The archive command will no longer be sent after this turn finishes.",
      cancelQueueConfirm: "Cancel queue",
      cancelAction: "Keep queued",
      toasts: {
        sent: "Archive command sent",
        queued: "Archive command queued for after this turn",
        canceled: "Queued archive canceled",
        failed: "Failed to trigger archive command",
      },
      settings: {
        sectionTitle: "Conversation archive",
        autoArchiveLabel: "Auto-archive and close tab after cleanup",
        autoArchiveHint:
          "Automatically archive and close the tab when this turn finishes after AI calls session_finish_archive.",
        commandLabel: "Archive command",
        commandHint:
          "Sent directly to the current conversation when you click the composer archive button. Can be concise instructions or a slash command / skill.",
        commandPlaceholder: "Enter the archive command or prompt sent to AI…",
        saveAction: "Save",
        resetAction: "Reset default",
        retryAction: "Retry",
        emptyError: "Archive command cannot be empty",
        savedToast: "Archive settings saved",
        resetToast: "Default archive settings restored",
        saveFailed: "Failed to save archive settings",
        invalidSettings: "Stored archive settings are invalid. Reset to restore defaults.",
      },
    },
    "zh-CN": {
      pluginTitle: "对话归档",
      settingsTitle: "对话归档设置",
      tooltipIdle: "让AI归档当前对话",
      tooltipQueued: "归档命令已排队 · 点击可取消",
      tooltipRunning: "正在执行归档清理…",
      tooltipPendingArchive: "清理完成，本轮结束后自动归档…",
      cancelQueueTitle: "取消归档排队？",
      cancelQueueMessage: "取消后，本轮结束时将不再自动发送归档命令。",
      cancelQueueConfirm: "取消排队",
      cancelAction: "保持排队",
      toasts: {
        sent: "已发送归档命令，等待 AI 清理完成",
        queued: "已排队：本轮结束后自动发送归档命令",
        canceled: "已取消归档排队",
        failed: "发送归档命令失败",
      },
      settings: {
        sectionTitle: "对话归档",
        autoArchiveLabel: "AI 清理完成后自动归档并关闭标签页",
        autoArchiveHint:
          "AI 确认无风险并调用 session_finish_archive 后，本轮结束自动归档对话并关闭当前标签页。",
        commandLabel: "归档命令",
        commandHint:
          "点击输入框底部归档图标后直接发送给当前对话，可写精简规则或单个斜杠命令 / Skill（如 /archive-session）。",
        commandPlaceholder: "输入发送给 AI 的归档命令或精简提示词…",
        saveAction: "保存",
        resetAction: "恢复默认",
        retryAction: "重试",
        emptyError: "归档命令不能为空",
        savedToast: "已保存归档设置",
        resetToast: "已恢复默认归档设置",
        saveFailed: "保存归档设置失败",
        invalidSettings: "已保存的归档设置无效，可点击恢复默认。",
      },
    },
  },
});
