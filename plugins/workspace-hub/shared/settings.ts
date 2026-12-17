import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const SUMMARY_MODEL_METADATA = "metadata";

export const WorkspaceHubSettingsSchema = z.object({
  promptInjectionEnabled: z.boolean().default(true),
  autoSummaryEnabled: z.boolean().default(true),
  summaryModel: z.string().default(SUMMARY_MODEL_METADATA),
});

export type WorkspaceHubSettings = z.infer<typeof WorkspaceHubSettingsSchema>;

export const DEFAULT_HUB_SETTINGS: WorkspaceHubSettings = {
  promptInjectionEnabled: true,
  autoSummaryEnabled: true,
  summaryModel: SUMMARY_MODEL_METADATA,
};

export const workspaceHubSettings = defineSettings({
  id: "workspace-hub",
  scope: "host",
  version: 2,
  schema: WorkspaceHubSettingsSchema,
});
