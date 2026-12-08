import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useSyncExternalStore } from "react";
import type { PluginExecutionDecision } from "./storage";
import {
  PluginExecutionApprovals,
  type PluginExecutionApprovalQueueState,
  type PluginExecutionApprovalRequest,
  type PluginExecutionApprovalsOptions,
} from "./store";

export type {
  PluginExecutionApprovalQueueState,
  PluginExecutionApprovalRequest,
  PluginExecutionApprovalsOptions,
  PluginExecutionDecision,
};
export { PluginExecutionApprovals };

/** Built-in plugins shipped with Paseo whose client bundles are trusted by default. */
export const DEFAULT_TRUSTED_PLUGIN_IDS: ReadonlySet<string> = new Set(["session-archive"]);

export const pluginExecutionApprovals = new PluginExecutionApprovals(AsyncStorage, {
  defaultTrustedPluginIds: DEFAULT_TRUSTED_PLUGIN_IDS,
});

export function usePluginExecutionApprovalQueue(): PluginExecutionApprovalQueueState {
  return useSyncExternalStore(
    pluginExecutionApprovals.subscribe,
    pluginExecutionApprovals.getQueueState,
    pluginExecutionApprovals.getQueueState,
  );
}

/**
 * Returns whether per-plugin client execution prompts are bypassed on this device,
 * or `null` while storage hydration is still in flight.
 */
export function usePluginExecutionApprovalBypass(): boolean | null {
  useEffect(() => {
    void pluginExecutionApprovals.load();
  }, []);
  return useSyncExternalStore(
    pluginExecutionApprovals.subscribe,
    pluginExecutionApprovals.getBypassState,
    pluginExecutionApprovals.getBypassState,
  );
}

/**
 * Returns true when turning bypass off is enforced in memory but clearing the persisted
 * bypass flag failed, so Settings can keep surfacing a retryable error across remounts.
 */
export function usePluginExecutionBypassDisableUnsaved(): boolean {
  return useSyncExternalStore(
    pluginExecutionApprovals.subscribe,
    pluginExecutionApprovals.isBypassDisableUnsaved,
    pluginExecutionApprovals.isBypassDisableUnsaved,
  );
}

/**
 * Returns the active per-plugin decision enforced on this device, or `null` when
 * unreviewed or when per-plugin approval prompts are bypassed on this device.
 */
export function usePluginExecutionDecision(
  serverId: string,
  pluginId: string,
): PluginExecutionDecision | null {
  const read = useCallback(
    () => pluginExecutionApprovals.getEffectiveDecision(serverId, pluginId),
    [pluginId, serverId],
  );
  return useSyncExternalStore(pluginExecutionApprovals.subscribe, read, read);
}
