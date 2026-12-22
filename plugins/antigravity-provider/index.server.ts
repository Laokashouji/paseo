import type { PluginServerContext } from "@getpaseo/plugin/server";
import {
  readArtifactContentRpc,
  readSwarmMediaRpc,
  readSwarmViewHtmlRpc,
  readWorkerTranscriptRpc,
  submitArtifactFeedbackRpc,
  watchArtifactsSubscription,
  watchSwarmStateSubscription,
} from "./shared/contracts.js";
import {
  emptyArtifactsSnapshot,
  readArtifactContent,
  watchArtifactsDirectory,
} from "./server/artifact-watcher.js";
import { createAntigravityProvider } from "./server/provider.js";
import {
  AntigravitySessionRegistry,
  type AntigravitySessionBinding,
} from "./server/session-registry.js";
import {
  emptySwarmSnapshot,
  readWorkerTranscript,
  watchSwarmDirectory,
} from "./server/swarm-watcher.js";
import { readSwarmCustomViewHtml, readSwarmMediaImage } from "./server/swarm-view.js";
import { Usage } from "./server/usage.js";

export default function contribute(server: PluginServerContext) {
  const registry = new AntigravitySessionRegistry();
  const usage = new Usage();

  server.registerUsageSource(usage.registration());
  server.registerProvider(createAntigravityProvider({ registry }));

  server.handle(watchSwarmStateSubscription, (input, context) => {
    let stopWatcher: (() => void) | null = null;
    let activeKey: string | null = null;

    const attachBinding = (binding: AntigravitySessionBinding) => {
      if (context.signal.aborted) return;
      const key = `${binding.appDataDir}:${binding.conversationId}`;
      if (key === activeKey) return;
      activeKey = key;
      stopWatcher?.();
      stopWatcher = watchSwarmDirectory({
        agentId: input.agentId,
        conversationId: binding.conversationId,
        appDataDir: binding.appDataDir,
        onSnapshot: (snapshot) => {
          if (context.signal.aborted) return;
          void context.push(snapshot).catch(() => {});
        },
      });
    };

    const unsubscribeBinding = registry.subscribeBinding(input.agentId, attachBinding);
    void registry
      .resolveAgentBinding(input.agentId)
      .then((binding) => {
        if (context.signal.aborted) return undefined;
        if (binding) {
          attachBinding(binding);
        } else {
          void context.push(emptySwarmSnapshot(input.agentId, null)).catch(() => undefined);
        }
        return undefined;
      })
      .catch(() => undefined);

    context.signal.addEventListener(
      "abort",
      () => {
        unsubscribeBinding();
        stopWatcher?.();
        stopWatcher = null;
      },
      { once: true },
    );
  });

  server.handle(readWorkerTranscriptRpc, async (input) => {
    const binding = await registry.resolveAgentBinding(input.agentId);
    if (!binding) {
      throw new Error("Antigravity session is not bound yet");
    }
    return readWorkerTranscript({
      appDataDir: binding.appDataDir,
      workerConversationId: input.workerConversationId,
      limit: input.limit,
    });
  });

  server.handle(readSwarmViewHtmlRpc, async (input) => {
    const binding = await registry.resolveAgentBinding(input.agentId);
    if (!binding) {
      throw new Error("Antigravity session is not bound yet");
    }
    const html = await readSwarmCustomViewHtml({
      appDataDir: binding.appDataDir,
      conversationId: binding.conversationId,
    });
    return { html };
  });

  server.handle(readSwarmMediaRpc, async (input) => {
    const binding = await registry.resolveAgentBinding(input.agentId);
    if (!binding) {
      throw new Error("Antigravity session is not bound yet");
    }
    return readSwarmMediaImage({
      appDataDir: binding.appDataDir,
      targetPath: input.path,
    });
  });

  server.handle(watchArtifactsSubscription, (input, context) => {
    let stopWatcher: (() => void) | null = null;
    let activeKey: string | null = null;

    const attachBinding = (binding: AntigravitySessionBinding) => {
      if (context.signal.aborted) return;
      const key = `${binding.appDataDir}:${binding.conversationId}`;
      if (key === activeKey) return;
      activeKey = key;
      stopWatcher?.();
      stopWatcher = watchArtifactsDirectory({
        agentId: input.agentId,
        conversationId: binding.conversationId,
        appDataDir: binding.appDataDir,
        registry,
        onSnapshot: (snapshot) => {
          if (context.signal.aborted) return;
          void context.push(snapshot).catch(() => {});
        },
      });
    };

    const unsubscribeBinding = registry.subscribeBinding(input.agentId, attachBinding);
    void registry
      .resolveAgentBinding(input.agentId)
      .then((binding) => {
        if (context.signal.aborted) return undefined;
        if (binding) {
          attachBinding(binding);
        } else {
          void context.push(emptyArtifactsSnapshot(input.agentId, null)).catch(() => undefined);
        }
        return undefined;
      })
      .catch(() => undefined);

    context.signal.addEventListener(
      "abort",
      () => {
        unsubscribeBinding();
        stopWatcher?.();
        stopWatcher = null;
      },
      { once: true },
    );
  });

  server.handle(readArtifactContentRpc, async (input) => {
    const binding = await registry.resolveAgentBinding(input.agentId);
    if (!binding) {
      throw new Error("Antigravity session is not bound yet");
    }
    return readArtifactContent({
      conversationId: binding.conversationId,
      appDataDir: binding.appDataDir,
      targetPath: input.path,
      registry,
    });
  });

  server.handle(submitArtifactFeedbackRpc, async (input, { paseo }) => {
    const comment = input.comment?.trim();
    const message = formatArtifactFeedbackMessage(input.fileName, input.decision, comment);

    await paseo.agents.ref(input.agentId).send(message);

    const binding = registry.getByAgentId(input.agentId);
    if (binding) {
      registry.clearArtifactFeedback(binding.conversationId, input.fileName);
    }

    return { sent: true, message };
  });

  return () => {};
}

function formatArtifactFeedbackMessage(
  fileName: string,
  decision: "approve" | "revise",
  comment: string | undefined,
): string {
  if (decision === "approve") {
    return comment
      ? `已审阅并批准 Artifact「${fileName}」，请继续执行。补充说明：${comment}`
      : `已审阅并批准 Artifact「${fileName}」，请继续执行。`;
  }
  return comment
    ? `针对 Artifact「${fileName}」提出修改意见：${comment}`
    : `请先暂停执行，我需要调整 Artifact「${fileName}」。`;
}
