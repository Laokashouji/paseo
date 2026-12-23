import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  dismissDecisionsRpc,
  getDecisionBoardRpc,
  getWorkspaceDecisionsRpc,
  submitDecisionsRpc,
  watchDecisionBoardSubscription,
  watchWorkspaceDecisionsSubscription,
} from "./shared/rpc.js";
import type { WorkspaceDecisionSummary } from "./shared/schema.js";
import { DecisionBoardService } from "./server/decision-service.js";
import { attachDecisionBoardHooks } from "./server/tools.js";

function workspaceSummariesFingerprint(
  workspaces: Readonly<Record<string, WorkspaceDecisionSummary>>,
): string {
  return JSON.stringify(
    Object.keys(workspaces)
      .sort()
      .map((workspaceId) => {
        const entry = workspaces[workspaceId]!;
        return [
          workspaceId,
          entry.pendingCount,
          entry.urgentCount,
          entry.submittedCount,
          entry.activeAgentCount,
        ];
      }),
  );
}

export default function contribute(server: PluginServerContext) {
  const service = new DecisionBoardService();

  server.handle(getDecisionBoardRpc, ({ agentId }) => service.getSnapshot(agentId));

  server.handle(getWorkspaceDecisionsRpc, (_input, { paseo }) =>
    service.getWorkspaceSummaries(paseo),
  );

  server.handle(submitDecisionsRpc, (input, { paseo }) => service.submitDecisions(paseo, input));

  server.handle(dismissDecisionsRpc, async ({ agentId, ids }) => {
    const res = await service.removeDecisions(agentId, ids);
    return {
      ok: true,
      snapshot: res.snapshot,
      removedIds: res.removedIds,
    };
  });

  // 纯事件驱动推送，绝不轮询
  server.handle(watchDecisionBoardSubscription, ({ agentId }, { push, signal }) => {
    let inFlight = false;
    let dirty = false;

    const pushLatest = async () => {
      if (signal.aborted) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        do {
          dirty = false;
          const snapshot = await service.getSnapshot(agentId);
          if (!signal.aborted) {
            await push(snapshot);
          }
        } while (dirty && !signal.aborted);
      } catch {
        // 忽略瞬时快照拉取异常
      } finally {
        inFlight = false;
      }
    };

    const off = service.onChange((changedAgentId) => {
      if (signal.aborted) return;
      if (changedAgentId === agentId) {
        void pushLatest();
      }
    });

    signal.addEventListener("abort", off, { once: true });
    void pushLatest();
  });

  // 整机单一工作区汇总流：按需事件驱动推送并做结构去重，避免侧边栏 N+1 RPC 风暴
  server.handle(watchWorkspaceDecisionsSubscription, (_input, { paseo, push, signal }) => {
    let inFlight = false;
    let dirty = false;
    let lastFingerprint: string | null = null;

    const pushLatest = async () => {
      if (signal.aborted) return;
      if (inFlight) {
        dirty = true;
        return;
      }
      inFlight = true;
      try {
        do {
          dirty = false;
          const summary = await service.getWorkspaceSummaries(paseo);
          if (signal.aborted) break;
          const nextFingerprint = workspaceSummariesFingerprint(summary.workspaces);
          if (nextFingerprint !== lastFingerprint) {
            lastFingerprint = nextFingerprint;
            await push(summary);
          }
        } while (dirty && !signal.aborted);
      } catch {
        // 忽略瞬时快照拉取异常，保留客户端上一次有效状态
      } finally {
        inFlight = false;
      }
    };

    const off = service.onWorkspaceSummaryChange(() => {
      if (signal.aborted) return;
      void pushLatest();
    });

    signal.addEventListener("abort", off, { once: true });
    void pushLatest();
  });

  const stopHooks = attachDecisionBoardHooks(server, service);

  return () => {
    stopHooks();
  };
}
