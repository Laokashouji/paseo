import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const WorkspaceHubSettingsSchema = z.object({
  promptInjectionEnabled: z.boolean().default(true),
});

export type WorkspaceHubSettings = z.infer<typeof WorkspaceHubSettingsSchema>;

export const DEFAULT_HUB_SETTINGS: WorkspaceHubSettings = {
  promptInjectionEnabled: true,
};

export const workspaceHubSettings = defineSettings({
  id: "workspace-hub",
  scope: "host",
  version: 2,
  schema: WorkspaceHubSettingsSchema,
});
