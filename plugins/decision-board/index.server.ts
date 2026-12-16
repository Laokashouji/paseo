import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  getDecisionBoardRpc,
  submitDecisionsRpc,
  watchDecisionBoardSubscription,
} from "./shared/rpc.js";
import { DecisionBoardService } from "./server/decision-service.js";
import { attachDecisionBoardHooks } from "./server/tools.js";

export default function contribute(server: PluginServerContext) {
  const service = new DecisionBoardService();

  server.handle(getDecisionBoardRpc, ({ agentId }) => service.getSnapshot(agentId));

  server.handle(submitDecisionsRpc, (input, { paseo }) => service.submitDecisions(paseo, input));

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

  const stopHooks = attachDecisionBoardHooks(server, service);

  return () => {
    stopHooks();
  };
}
