import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import {
  TASK_STATUS_LABEL,
  type HubSnapshot,
  type StoredHubState,
  type SummaryModelOption,
} from "../shared/schema.js";
import { SUMMARY_MODEL_METADATA, type WorkspaceHubSettings } from "../shared/settings.js";

type PaseoApi = PluginHandlerContext["paseo"];

interface ResolvedSummaryModel {
  provider: string;
  thinkingOptionId?: string;
  hostInstructions?: string;
}

const LIGHTWEIGHT_MODEL_HINTS = ["hydrogen", "flash", "haiku", "mini", "nano", "lite"] as const;
const SUMMARY_TIMEOUT_MS = 45_000;
const MAX_SUMMARY_CHARS = 320;
const MAX_ACTIVE_TASK_REPLIES = 6;

// 部分 Provider 正常结束会话，却把额度或限流提示作为普通助手消息返回。
export function isProviderError(text: string): boolean {
  const t = text.trim().replace(/^\s*⚠\uFE0F?\s*/gm, "");
  if (!t) return false;
  return (
    /^\[System Error\]/im.test(t) ||
    /\bACP process\b.*(exited|terminated|closed|crash|restart|died|EOF|disconnect)/i.test(t) ||
    /^Provider process exited/im.test(t) ||
    /^(?:(?:API Error:\s*|HTTP\s+)429\b|(?:429\s+)?Too many requests\b)/im.test(t) ||
    /^(?:Individual quota reached|Quota exceeded|Rate limit (?:reached|exceeded)|You(?:'ve| have) (?:hit|reached) your usage limit)\b/im.test(
      t,
    )
  );
}

// 旧版可能已把报错写入 goal。快照、列表和直接读账本的对话提醒统一过滤。
export function readSummary(state: StoredHubState) {
  const summaryStale = state.summaryStale === true || isProviderError(state.goal);
  return {
    goal: summaryStale ? "" : state.goal.trim(),
    summaryUpdatedAt: summaryStale ? null : state.summaryUpdatedAt,
    summaryStale,
  };
}

export function applySummaryResult(
  state: StoredHubState,
  sourceRevision: number,
  generated: string | null,
): StoredHubState {
  // 后台生成期间手动更新的概览优先，迟到的结果也不能把它标为过期。
  if (!state.enabled || state.summarySourceRevision > sourceRevision) return state;
  if (!generated || state.revision !== sourceRevision) {
    return { ...state, summaryStale: true };
  }
  return {
    ...state,
    revision: readSummary(state).goal ? state.revision : state.revision + 1,
    goal: generated,
    summaryStale: false,
    summaryUpdatedAt: new Date().toISOString(),
    summarySourceRevision: sourceRevision,
  };
}

function cleanGeneratedSummary(raw: string): string {
  let text = raw.trim();
  // 去掉模型偶发包裹的 markdown 代码块或首尾引号
  text = text.replace(/^```(?:markdown|md|text)?\s*\n?/i, "").replace(/\n?```\s*$/i, "");
  text = text.replace(/^["“「]+|["”」]+$/g, "").trim();
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6);
  const joined = lines.join("\n").trim();
  if (joined.length <= MAX_SUMMARY_CHARS) return joined;
  return `${joined.slice(0, MAX_SUMMARY_CHARS - 1).trimEnd()}…`;
}

export function computeSummaryFingerprint(snapshot: HubSnapshot): string {
  const active = snapshot.tasks
    .filter((t) => t.status !== "done" && t.status !== "watching")
    .map((t) => `${t.code}:${t.status}:${t.title}:${t.blockerNote}:${t.latestUpdate.slice(0, 80)}`);
  const watching = snapshot.tasks
    .filter((t) => t.status === "watching")
    .map((t) => `${t.code}:${t.title}:${t.blockerNote}:${t.latestUpdate.slice(0, 60)}`);
  const done = snapshot.tasks.filter((t) => t.status === "done").map((t) => `${t.code}:${t.title}`);
  const constraints = snapshot.pinnedConstraints.map((c) => c.text);
  return JSON.stringify({
    active,
    watching,
    done,
    constraints,
    branch: snapshot.integrationBranch,
  });
}

interface MetadataProviderEntry {
  provider: string;
  model?: string | null;
  thinkingOptionId?: string | null;
}

interface DaemonMetadataGeneration {
  providers?: MetadataProviderEntry[];
  instructions?: string;
}

async function readMetadataGenerationConfig(paseo: PaseoApi): Promise<DaemonMetadataGeneration> {
  try {
    const configApi = (paseo as { config?: { get?: () => Promise<{ config?: unknown }> } }).config;
    if (typeof configApi?.get !== "function") return {};
    const res = await configApi.get();
    const cfg = res?.config as { metadataGeneration?: DaemonMetadataGeneration } | undefined;
    return cfg?.metadataGeneration ?? {};
  } catch {
    return {};
  }
}

function formatModelSpec(provider: string, model?: string | null): string {
  return model?.trim() ? `${provider}/${model.trim()}` : provider;
}

export async function listSummaryModelOptions(paseo: PaseoApi): Promise<{
  metadataModelLabel: string;
  options: SummaryModelOption[];
}> {
  const metaCfg = await readMetadataGenerationConfig(paseo);
  const firstMeta = metaCfg.providers?.[0];
  const metadataModelLabel = firstMeta
    ? formatModelSpec(firstMeta.provider, firstMeta.model)
    : "未配置（将自动选用可用轻量模型）";

  const options: SummaryModelOption[] = [
    {
      value: SUMMARY_MODEL_METADATA,
      label: firstMeta
        ? `跟随元数据模型（${metadataModelLabel}）`
        : "跟随 Paseo 元数据模型（默认）",
    },
  ];
  const seen = new Set<string>([SUMMARY_MODEL_METADATA]);

  try {
    const snap = await paseo.providers.snapshot();
    for (const entry of snap.entries ?? []) {
      if (!entry.enabled || entry.status !== "ready") continue;
      const models = entry.models ?? [];
      if (models.length === 0) {
        const value = entry.provider;
        if (!seen.has(value)) {
          seen.add(value);
          options.push({ value, label: entry.label?.trim() || entry.provider });
        }
        continue;
      }
      for (const model of models) {
        const value = `${entry.provider}/${model.id}`;
        if (seen.has(value)) continue;
        seen.add(value);
        options.push({
          value,
          label: `${entry.label?.trim() || entry.provider} / ${model.label?.trim() || model.id}`,
        });
      }
    }
  } catch {
    // 快照失败时退回基础选项
  }

  return { metadataModelLabel, options };
}

async function pickFallbackLightweightModel(paseo: PaseoApi): Promise<ResolvedSummaryModel | null> {
  try {
    const snap = await paseo.providers.snapshot();
    const available = (snap.entries ?? []).filter((e) => e.enabled && e.status === "ready");
    for (const hint of LIGHTWEIGHT_MODEL_HINTS) {
      for (const prov of available) {
        const models = prov.models ?? [];
        const matched = models.find((m) => m.id.toLowerCase().includes(hint));
        if (matched) {
          return { provider: `${prov.provider}/${matched.id}` };
        }
      }
    }
  } catch {
    // 忽略快照失败
  }

  try {
    const avail = await paseo.providers.listAvailable();
    const first = avail.providers.find((p) => p.available);
    if (first) return { provider: first.provider };
  } catch {
    // 忽略
  }
  return null;
}

export async function resolveSummaryModelConfig(
  paseo: PaseoApi,
  settings: WorkspaceHubSettings,
): Promise<ResolvedSummaryModel | null> {
  const metaCfg = await readMetadataGenerationConfig(paseo);
  const hostInstructions = metaCfg.instructions?.trim() || undefined;
  const custom = settings.summaryModel?.trim();

  if (custom && custom !== SUMMARY_MODEL_METADATA) {
    return {
      provider: custom,
      hostInstructions,
    };
  }

  let availableProviders = new Set<string>();
  try {
    const avail = await paseo.providers.listAvailable();
    availableProviders = new Set(avail.providers.filter((p) => p.available).map((p) => p.provider));
  } catch {
    // 允许直接尝试元数据配置的第一项
  }

  for (const entry of metaCfg.providers ?? []) {
    if (!entry.provider) continue;
    if (availableProviders.size > 0 && !availableProviders.has(entry.provider)) continue;
    return {
      provider: formatModelSpec(entry.provider, entry.model),
      ...(entry.thinkingOptionId ? { thinkingOptionId: entry.thinkingOptionId } : {}),
      hostInstructions,
    };
  }

  const fallback = await pickFallbackLightweightModel(paseo);
  return fallback ? { ...fallback, hostInstructions } : null;
}

async function fetchBriefLatestReply(paseo: PaseoApi, agentId: string): Promise<string> {
  try {
    const page = await paseo.agents.ref(agentId).timeline.refetch({ direction: "tail", limit: 6 });
    for (let i = page.entries.length - 1; i >= 0; i -= 1) {
      const item = page.entries[i]?.item as { type?: string; text?: string } | undefined;
      if (
        item?.type === "assistant_message" &&
        typeof item.text === "string" &&
        item.text.trim() &&
        !isProviderError(item.text)
      ) {
        return item.text.replace(/\s+/g, " ").trim().slice(0, 240);
      }
    }
  } catch {
    // 忽略单条时间线读取失败
  }
  return "";
}

function appendSecondarySummarySections(
  lines: string[],
  watchingTasks: HubSnapshot["tasks"],
  doneTasks: HubSnapshot["tasks"],
): void {
  if (watchingTasks.length > 0) {
    lines.push("", `观察中任务（${watchingTasks.length} 条，本轮已收口待复查）：`);
    for (const t of watchingTasks) {
      const detail = t.blockerNote || t.latestUpdate.slice(0, 100);
      lines.push(`- ${t.title}${detail ? ` — ${detail}` : ""}`);
    }
  }

  if (doneTasks.length > 0) {
    lines.push("", `已完成任务（${doneTasks.length} 条）：`);
    for (const t of doneTasks) {
      lines.push(`- ${t.title}${t.latestUpdate ? ` — ${t.latestUpdate.slice(0, 100)}` : ""}`);
    }
  }
}

async function buildSummaryPrompt(
  paseo: PaseoApi,
  snapshot: HubSnapshot,
  hostInstructions?: string,
): Promise<string> {
  const activeTasks = snapshot.tasks
    .filter((t) => t.status !== "done" && t.status !== "watching")
    .slice(0, 15);
  const watchingTasks = snapshot.tasks.filter((t) => t.status === "watching").slice(0, 10);
  const doneTasks = snapshot.tasks.filter((t) => t.status === "done").slice(0, 8);

  const lines: string[] = [
    "你是工作空间任务概览生成器。不要调用任何工具，不要读写任何文件，只根据下方事实直接输出工作区概览正文。",
    "写作要求：",
    "- 用 2-4 行简洁明了的中文概括：当前主线在推进什么、关键进展到哪、以及阻塞或待拍板卡点（不强求一句话，也不要堆砌客套或任务编号 ID）。",
    "- 可用极简短句或无序要点（•），总字数控制在 40-180 字；不要输出标题、代码块或免责声明。",
  ];
  if (hostInstructions) {
    lines.push(`- 额外偏好：${hostInstructions}`);
  }

  lines.push("", `工作空间：${snapshot.title}`);
  if (snapshot.integrationBranch) {
    lines.push(`主合入分支：${snapshot.integrationBranch}`);
  }
  if (snapshot.goal.trim()) {
    lines.push(`上一版概览（供参考，需按最新事实更新）：${snapshot.goal.trim()}`);
  }

  if (snapshot.pinnedConstraints.length > 0) {
    lines.push("", "置顶约束：");
    for (const c of snapshot.pinnedConstraints.slice(-5)) {
      lines.push(`- ${c.text}`);
    }
  }

  lines.push("", `未完成任务（${activeTasks.length} 条）：`);
  let fetchedReplies = 0;
  for (const t of activeTasks) {
    const ext =
      t.agent?.isExternal && t.agent.workspaceTitle ? `，来自 ${t.agent.workspaceTitle}` : "";
    let detail = t.blockerNote || t.latestUpdate;
    if (!detail && t.agent && fetchedReplies < MAX_ACTIVE_TASK_REPLIES) {
      fetchedReplies += 1;
      detail = await fetchBriefLatestReply(paseo, t.agent.id);
    }
    const suffix = detail ? ` — ${detail}` : "";
    lines.push(`- [${TASK_STATUS_LABEL[t.status]}${ext}] ${t.title}${suffix}`);
  }

  appendSecondarySummarySections(lines, watchingTasks, doneTasks);
  return lines.join("\n");
}

export async function generateWorkspaceSummary(
  paseo: PaseoApi,
  snapshot: HubSnapshot,
  settings: WorkspaceHubSettings,
): Promise<string | null> {
  if (snapshot.tasks.length === 0) return null;

  const modelCfg = await resolveSummaryModelConfig(paseo, settings);
  if (!modelCfg) return null;

  const targetWsId =
    snapshot.homeWorkspaceId || snapshot.workspaces[0]?.id || snapshot.currentWorkspaceId;
  if (!targetWsId || targetWsId.startsWith("hub_")) return null;
  const prompt = await buildSummaryPrompt(paseo, snapshot, modelCfg.hostInstructions);
  const handle = await paseo.workspaces.ref(targetWsId).agents.create({
    background: true,
    title: "[workspace-hub] 自动概览",
    config: {
      provider: modelCfg.provider,
      ...(modelCfg.thinkingOptionId ? { thinkingOptionId: modelCfg.thinkingOptionId } : {}),
    },
    prompt,
  });

  try {
    const result = await handle.waitForFinish(SUMMARY_TIMEOUT_MS);
    if (result.status !== "idle" || result.error) return null;
    const page = await handle.timeline.refetch({ direction: "tail", limit: 6 });
    for (let i = page.entries.length - 1; i >= 0; i -= 1) {
      const item = page.entries[i]?.item as { type?: string; text?: string } | undefined;
      if (item?.type !== "assistant_message") continue;
      // 末条消息出错时不能向前回退到中间进度。
      if (typeof item.text !== "string" || isProviderError(item.text)) return null;
      const cleaned = cleanGeneratedSummary(item.text);
      return cleaned && !isProviderError(cleaned) ? cleaned : null;
    }
    return null;
  } finally {
    await handle.archive().catch(() => {});
    await handle.detach().catch(() => {});
  }
}
