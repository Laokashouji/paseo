import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const DEFAULT_ARCHIVE_COMMAND = [
  "清理本对话产生的工程残留（worktree、临时分支、临时文件与临时终端），不要动其他并行对话的改动。",
  "如有未提交、未合并或冲突风险，先停下说明；确认干净后调用 session_finish_archive 并简短汇报。",
].join("\n");

export const SessionArchiveSettingsSchema = z.object({
  autoArchiveAfterCleanup: z.boolean().default(true),
  archiveCommand: z.string().trim().min(1).default(DEFAULT_ARCHIVE_COMMAND),
});

export type SessionArchiveSettings = z.infer<typeof SessionArchiveSettingsSchema>;

export const DEFAULT_SESSION_ARCHIVE_SETTINGS: SessionArchiveSettings = {
  autoArchiveAfterCleanup: true,
  archiveCommand: DEFAULT_ARCHIVE_COMMAND,
};

export const sessionArchiveSettings = defineSettings({
  id: "general",
  scope: "host",
  version: 1,
  schema: SessionArchiveSettingsSchema,
});
