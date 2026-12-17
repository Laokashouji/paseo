import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  acceptProposedTasksRpc,
  addConstraintRpc,
  advanceTaskRpc,
  assignTaskAgentRpc,
  attachWorkspaceRpc,
  commitWorkspaceRpc,
  createHubRpc,
  createTaskRpc,
  deleteTaskRpc,
  detachWorkspaceRpc,
  forkTaskToNewAgentRpc,
  getHubBadgeRpc,
  getHubSnapshotRpc,
  getSummaryModelOptionsRpc,
  integrateBranchRpc,
  joinHubRpc,
  leaveHubRpc,
  linkAgentRpc,
  listHubsRpc,
  listLinkableAgentsRpc,
  listLinkableWorkspacesRpc,
  openOrCreateCoordinatorRpc,
  refreshSummaryRpc,
  removeConstraintRpc,
  setCoordinatorRpc,
  setHubEnabledRpc,
  spawnTaskAgentRpc,
  unlinkAgentRpc,
  updateBriefRpc,
  updateTaskRpc,
  watchHubActivationSubscription,
  watchHubSubscription,
} from "./shared/rpc.js";
import { workspaceHubSettings } from "./shared/settings.js";
import { WorkspaceHubService } from "./server/hub-service.js";
import { attachHubHooks } from "./server/tools.js";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(workspaceHubSettings);
  const service = new WorkspaceHubService(settings);

  server.handle(setHubEnabledRpc, (input, { paseo }) =>
    service.setHubEnabled(paseo, {
      ...input,
      ...(input.setAsCoordinator && input.initialAgentId
        ? { coordinatorAgentId: input.initialAgentId }
        : {}),
    }),
  );
  server.handle(listHubsRpc, async () => ({ hubs: await service.listHubs() }));
  server.handle(createHubRpc, (input, { paseo }) => service.createHub(paseo, input));
  server.handle(joinHubRpc, (input, { paseo }) => service.joinHub(paseo, input));
  server.handle(leaveHubRpc, (input, { paseo }) => service.leaveHub(paseo, input));
  server.handle(getHubSnapshotRpc, ({ workspaceId, agentId, hubId }, { paseo }) =>
    service.buildSnapshot(paseo, workspaceId, { agentId, hubId }),
  );
  server.handle(getHubBadgeRpc, ({ workspaceId, agentId }, { paseo }) =>
    service.getBadge(paseo, workspaceId, agentId),
  );
  server.handle(updateBriefRpc, (input, { paseo }) => service.updateBrief(paseo, input));
  server.handle(addConstraintRpc, (input, { paseo }) => service.addConstraint(paseo, input));
  server.handle(removeConstraintRpc, (input, { paseo }) => service.removeConstraint(paseo, input));
  server.handle(createTaskRpc, (input, { paseo }) => service.createTask(paseo, input));
  server.handle(acceptProposedTasksRpc, (input, { paseo }) =>
    service.acceptProposedTasks(paseo, input),
  );
  server.handle(advanceTaskRpc, (input, { paseo }) => service.advanceTask(paseo, input));
  server.handle(forkTaskToNewAgentRpc, (input, { paseo }) =>
    service.forkTaskToNewAgent(paseo, input),
  );
  server.handle(assignTaskAgentRpc, (input, { paseo }) => service.assignTaskAgent(paseo, input));
  server.handle(updateTaskRpc, (input, { paseo }) => service.updateTask(paseo, input));
  server.handle(deleteTaskRpc, (input, { paseo }) => service.deleteTask(paseo, input));
  server.handle(spawnTaskAgentRpc, (input, { paseo }) => service.spawnTaskAgent(paseo, input));
  server.handle(openOrCreateCoordinatorRpc, (input, { paseo }) =>
    service.openOrCreateCoordinator(paseo, input),
  );
  server.handle(setCoordinatorRpc, (input, { paseo }) => service.setCoordinator(paseo, input));
  server.handle(listLinkableWorkspacesRpc, async ({ rootWorkspaceId }, { paseo }) => ({
    workspaces: await service.listLinkableWorkspaces(paseo, rootWorkspaceId),
  }));
  server.handle(attachWorkspaceRpc, ({ rootWorkspaceId, targetWorkspaceId }, { paseo }) =>
    service.attachWorkspace(paseo, rootWorkspaceId, targetWorkspaceId),
  );
  server.handle(detachWorkspaceRpc, ({ rootWorkspaceId, targetWorkspaceId, force }, { paseo }) =>
    service.detachWorkspace(paseo, rootWorkspaceId, targetWorkspaceId, force),
  );
  server.handle(listLinkableAgentsRpc, async ({ rootWorkspaceId, query }, { paseo }) => ({
    agents: await service.listLinkableAgents(paseo, rootWorkspaceId, query),
  }));
  server.handle(linkAgentRpc, async ({ rootWorkspaceId, agentId }, { paseo }) => {
    const res = await service.linkAgent(paseo, rootWorkspaceId, agentId);
    return res.snapshot;
  });
  server.handle(unlinkAgentRpc, ({ rootWorkspaceId, agentId }, { paseo }) =>
    service.unlinkAgent(paseo, rootWorkspaceId, agentId),
  );
  server.handle(refreshSummaryRpc, ({ workspaceId }, { paseo }) =>
    service.refreshSummary(paseo, workspaceId),
  );
  server.handle(getSummaryModelOptionsRpc, (_input, { paseo }) =>
    service.getSummaryModelOptions(paseo),
  );
  server.handle(commitWorkspaceRpc, (input, { paseo }) => service.commitWorkspace(paseo, input));
  server.handle(integrateBranchRpc, (input, { paseo }) => service.integrateBranch(paseo, input));

  // 纯事件驱动推送，绝不轮询
  server.handle(
    watchHubSubscription,
    ({ workspaceId, agentId, hubId }, { paseo, push, signal }) => {
      let resolvedRootId: string | null = hubId ?? null;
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
            const snap = await service.buildSnapshot(paseo, workspaceId, { agentId, hubId });
            resolvedRootId = snap.enabled ? snap.hubId || snap.rootWorkspaceId : null;
            if (!signal.aborted) {
              await push(snap);
            }
          } while (dirty && !signal.aborted);
        } catch {
          // 忽略瞬时快照拉取异常
        } finally {
          inFlight = false;
        }
      };

      const offChange = service.onChange((changedRootId) => {
        if (signal.aborted) return;
        if (changedRootId === "*" || !resolvedRootId || changedRootId === resolvedRootId) {
          void pushLatest();
        }
      });

      const offActivation = service.onActivation((event) => {
        if (signal.aborted) return;
        const matchesAgent = Boolean(agentId && event.affectedAgentIds.includes(agentId));
        const matchesWs = !agentId && event.affectedWorkspaceIds.includes(workspaceId);
        const matchesHub = Boolean(resolvedRootId && event.hubId === resolvedRootId);
        if (matchesAgent || matchesWs || matchesHub) {
          void pushLatest();
        }
      });

      signal.addEventListener(
        "abort",
        () => {
          offChange();
          offActivation();
        },
        { once: true },
      );
      void pushLatest();
    },
  );

  // 轻量激活事件流：当 Agent 调 hub_enable 或跨区拉入对话时即时唤起未订阅面板的胶囊与顶栏
  server.handle(watchHubActivationSubscription, (_input, { push, signal }) => {
    const off = service.onActivation((event) => {
      if (signal.aborted) return;
      void push(event).catch(() => {});
    });
    signal.addEventListener("abort", off, { once: true });
  });

  const cleanups: Array<() => void> = [];
  cleanups.push(attachHubHooks(server, service));
  cleanups.push(
    settings.subscribe(() => {
      service.notifyAllChanged();
    }),
  );

  const notifyForWorkspace = async (
    workspaceId: string | null,
    paseo: Parameters<typeof service.resolveRootWorkspaceId>[0],
  ) => {
    if (!workspaceId) return;
    try {
      if (!(await service.isWorkspaceEnabled(paseo, workspaceId))) return;
      const rootId = await service.resolveRootWorkspaceId(paseo, workspaceId);
      service.notifyChanged(rootId);
    } catch {
      // 未开启或瞬时异常时不广播
    }
  };

  const notifyForAgent = async (
    agent: { id: string; workspaceId: string | null; background: boolean },
    paseo: Parameters<typeof service.resolveRootWorkspaceId>[0],
  ) => {
    if (agent.background) return;
    try {
      const roots = await service.findHubRootsReferencingAgent(paseo, {
        agentId: agent.id,
        workspaceId: agent.workspaceId,
      });
      for (const rootId of roots) {
        service.notifyChanged(rootId);
      }
    } catch {
      // 未开启或瞬时异常时不广播
    }
  };

  cleanups.push(
    server.addHook("agent.create.after", async ({ agent }, { paseo }) => {
      if (agent.background) return;
      try {
        await service.handleAgentCreateAfter(paseo, agent);
      } catch {
        // 忽略守护进程瞬时异常，不影响对话创建
      }
    }),
  );
  cleanups.push(
    server.addHook("agent.turn.before", async ({ agent }, { paseo }) => {
      await notifyForAgent(agent, paseo);
    }),
  );
  cleanups.push(
    server.addHook("agent.turn.after", async ({ agent }, { paseo }) => {
      if (agent.background) return;
      try {
        await service.handleAgentTurnAfter(paseo, agent);
      } catch {
        // 忽略守护进程关闭或瞬时连接中断引发的尾处理异常
      }
    }),
  );
  cleanups.push(
    server.addHook("agent.archive.after", async ({ agent }, { paseo }) => {
      if (agent.background) return;
      try {
        await service.handleAgentArchiveAfter(paseo, agent);
      } catch {
        // 忽略归档尾处理瞬时异常
      }
    }),
  );
  cleanups.push(
    server.addHook("workspace.create.after", async ({ workspace }, { paseo }) => {
      service.invalidateRootCache();
      await notifyForWorkspace(workspace.id, paseo);
    }),
  );
  cleanups.push(
    server.addHook("workspace.archive.after", async ({ workspace }, { paseo }) => {
      service.invalidateRootCache();
      await notifyForWorkspace(workspace.id, paseo);
    }),
  );

  return () => {
    service.dispose();
    for (const stop of cleanups) stop();
  };
}
