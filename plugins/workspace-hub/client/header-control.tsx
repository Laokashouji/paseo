import type { PluginButtonIconProps, PluginClientContext } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import { activeHeaderButtons, toggleExplorerTasks } from "./theme.js";

function TasksIcon({ size, color }: PluginButtonIconProps): ReactElement {
  return <Icon name="ListTodo" size={size} color={color} />;
}

/**
 * 顶部工作区入口：点击直接展开或收起右侧 Explorer「任务」伴随栏，
 * 让用户在当前对话旁直接查看任务、点击切换对话，避免单独跳去全屏标签页。
 */
export function contributeHeaderControls(client: PluginClientContext): () => void {
  let disposed = false;
  let releaseSubscription: (() => void) | null = null;

  const ensureHeaderButton = (workspaceId: string) => {
    if (disposed || activeHeaderButtons.has(workspaceId)) return;
    const reg = client.addHeaderButton({
      id: "workspace-hub-menu",
      workspaceId,
      button: {
        title: "展开或收起右侧任务栏",
        icon: TasksIcon,
        label: "任务",
        behavior: {
          kind: "action",
          onPress() {
            try {
              toggleExplorerTasks(client.workspaceLayout(workspaceId));
            } catch {
              // 工作空间暂不可用时静默忽略
            }
          },
        },
      },
    });
    activeHeaderButtons.set(workspaceId, reg);
  };

  const syncWorkspaces = (entries: ReadonlyArray<{ id: string; background?: boolean }>) => {
    if (disposed) return;
    const activeIds = new Set<string>();
    for (const ws of entries) {
      if (ws.background) continue;
      activeIds.add(ws.id);
      ensureHeaderButton(ws.id);
    }
    for (const [id, reg] of activeHeaderButtons) {
      if (!activeIds.has(id)) {
        reg.remove();
        activeHeaderButtons.delete(id);
      }
    }
  };

  const startWatching = async () => {
    try {
      const result = await client.paseo.workspaces.list({ subscribe: {} });
      if (disposed) {
        await result.subscription.release();
        return;
      }
      syncWorkspaces(result.entries);
      const off = client.paseo.workspaces.subscribe((update) => {
        if (disposed) return;
        if (update.kind === "upsert" && update.workspace) {
          if (update.workspace.background) {
            const reg = activeHeaderButtons.get(update.workspace.id);
            if (reg) {
              reg.remove();
              activeHeaderButtons.delete(update.workspace.id);
            }
          } else {
            ensureHeaderButton(update.workspace.id);
          }
        } else if (update.kind === "remove") {
          const reg = activeHeaderButtons.get(update.id);
          if (reg) {
            reg.remove();
            activeHeaderButtons.delete(update.id);
          }
        }
      });
      releaseSubscription = () => {
        off();
        void result.subscription.release();
      };
    } catch {
      // 忽略工作空间订阅初始化异常
    }
  };

  void startWatching();

  return () => {
    disposed = true;
    releaseSubscription?.();
    releaseSubscription = null;
    for (const reg of activeHeaderButtons.values()) {
      reg.remove();
    }
    activeHeaderButtons.clear();
  };
}
