import type { PluginTheme } from "@getpaseo/plugin";
import {
  useRpc,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { z } from "zod";
import { acceptProposedTasksRpc } from "../shared/rpc.js";
import { ProposedTaskItemSchema } from "../shared/schema.js";
import { publishHubSnapshot, useHubSnapshot } from "./hub-store.js";
import { withAlpha } from "./theme.js";

export const PROPOSAL_CARD_KIND = "hub-proposal";
export const PROPOSAL_CARD_VERSION = 1;

export const proposalTimelineDataSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({
    state: z.literal("ready"),
    proposalId: z.string(),
    workspaceId: z.string(),
    items: z.array(ProposedTaskItemSchema),
  }),
]);

export type ProposalTimelineData = z.output<typeof proposalTimelineDataSchema>;

type ToolCallItem = Parameters<
  PluginTimelineTransformerContribution<"tool_call">["transform"]
>[0]["item"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isProposeToolName(name: string): boolean {
  const tool = "hub_propose_tasks";
  return (
    name === tool ||
    name.endsWith(`_${tool}`) ||
    name.endsWith(`.${tool}`) ||
    name.endsWith(`/${tool}`)
  );
}

function readToolOutputText(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const parts = value
      .map((part) => {
        if (typeof part === "string") return part;
        if (isRecord(part) && typeof part.text === "string") return part.text;
        return null;
      })
      .filter((part): part is string => part !== null);
    return parts.length > 0 ? parts.join("\n") : null;
  }
  if (!isRecord(value)) return null;
  for (const key of ["output", "content", "text", "message"]) {
    if (key in value) {
      const extracted = readToolOutputText(value[key]);
      if (extracted !== null) return extracted;
    }
  }
  return null;
}

const rawProposalOutputSchema = z.object({
  kind: z.literal("workspace-hub.proposal"),
  proposalId: z.string().min(1),
  workspaceId: z.string().min(1),
  items: z.array(ProposedTaskItemSchema).min(1),
});

export function transformProposalToolCall({ item }: { item: ToolCallItem }) {
  if (!isProposeToolName(item.name)) return undefined;
  if (item.status === "running") {
    return {
      items: [
        {
          type: "plugin" as const,
          kind: PROPOSAL_CARD_KIND,
          version: PROPOSAL_CARD_VERSION,
          data: { state: "running" as const },
        },
      ],
    };
  }
  if (item.status !== "completed") return undefined;
  const detail: unknown = item.detail;
  if (!isRecord(detail) || !("output" in detail)) return undefined;
  if (isRecord(detail.output) && detail.output.isError === true) return undefined;
  const text = readToolOutputText(detail.output);
  if (!text) return undefined;
  try {
    const parsed = rawProposalOutputSchema.safeParse(JSON.parse(text));
    if (!parsed.success) return undefined;
    return {
      items: [
        {
          type: "plugin" as const,
          kind: PROPOSAL_CARD_KIND,
          version: PROPOSAL_CARD_VERSION,
          data: {
            state: "ready" as const,
            proposalId: parsed.data.proposalId,
            workspaceId: parsed.data.workspaceId,
            items: parsed.data.items,
          },
        },
      ],
    };
  } catch {
    return undefined;
  }
}

function createThemedStyles(theme: PluginTheme) {
  const border = theme.colors.border;
  const borderSoft = withAlpha(border, 0.5);
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const accent = theme.colors.accent;
  const success = theme.colors.statusSuccess;
  const danger = theme.colors.statusDanger;

  return StyleSheet.create({
    runningRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingVertical: 4,
    },
    card: {
      borderWidth: 1,
      borderRadius: 10,
      overflow: "hidden",
      borderColor: border,
      backgroundColor: theme.colors.surface1,
      marginVertical: 4,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderBottomWidth: 1,
      borderBottomColor: borderSoft,
    },
    headerTitle: {
      fontSize: 12.5,
      fontWeight: "600",
      color: fg,
    },
    headerAction: {
      fontSize: 12,
      color: muted,
    },
    itemRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 9,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: borderSoft,
    },
    checkboxIdle: {
      width: 16,
      height: 16,
      borderRadius: 4,
      borderWidth: 1.5,
      borderColor: border,
      marginTop: 2,
      alignItems: "center",
      justifyContent: "center",
    },
    checkboxChecked: {
      width: 16,
      height: 16,
      borderRadius: 4,
      borderWidth: 1.5,
      borderColor: accent,
      backgroundColor: accent,
      marginTop: 2,
      alignItems: "center",
      justifyContent: "center",
    },
    checkboxAccepted: {
      width: 16,
      height: 16,
      borderRadius: 4,
      backgroundColor: withAlpha(success, 0.16),
      marginTop: 2,
      alignItems: "center",
      justifyContent: "center",
    },
    itemTitle: {
      fontSize: 13,
      lineHeight: 18,
      color: fg,
    },
    itemTitleAccepted: {
      fontSize: 13,
      lineHeight: 18,
      color: muted,
    },
    itemNote: {
      fontSize: 11.5,
      lineHeight: 16,
      color: muted,
    },
    codeBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 4,
      backgroundColor: withAlpha(success, 0.14),
    },
    codeBadgeText: {
      fontSize: 11,
      fontFamily: "monospace",
      fontWeight: "500",
      color: success,
    },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingHorizontal: 12,
      paddingVertical: 9,
      gap: 8,
    },
    mutedText: {
      fontSize: 12,
      color: muted,
    },
    successText: {
      fontSize: 12,
      color: success,
    },
    errorText: {
      fontSize: 12,
      color: danger,
    },
    primaryBtn: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: accent,
    },
    primaryBtnDisabled: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: accent,
      opacity: 0.45,
    },
    primaryBtnText: {
      fontSize: 12,
      fontWeight: "500",
      color: theme.colors.accentForeground,
    },
  });
}

type CardThemed = ReturnType<typeof createThemedStyles>;

function ProposalRow({
  item,
  checked,
  acceptedCode,
  theme,
  themed,
  onToggle,
}: {
  item: { id: string; title: string; note: string };
  checked: boolean;
  acceptedCode: string | null;
  theme: PluginTheme;
  themed: CardThemed;
  onToggle: (id: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => {
    if (!acceptedCode) onToggle(item.id);
  }, [acceptedCode, item.id, onToggle]);

  let box: ReactElement;
  if (acceptedCode) {
    box = (
      <View style={themed.checkboxAccepted}>
        <Icon name="Check" size={11} color={theme.colors.statusSuccess} />
      </View>
    );
  } else if (checked) {
    box = (
      <View style={themed.checkboxChecked}>
        <Icon name="Check" size={11} color={theme.colors.accentForeground} />
      </View>
    );
  } else {
    box = <View style={themed.checkboxIdle} />;
  }

  return (
    <Pressable
      accessibilityRole="button"
      disabled={Boolean(acceptedCode)}
      onPress={handlePress}
      style={themed.itemRow}
    >
      {box}
      <View style={styles.textCol}>
        <Text style={acceptedCode ? themed.itemTitleAccepted : themed.itemTitle}>{item.title}</Text>
        {item.note ? <Text style={themed.itemNote}>{item.note}</Text> : null}
      </View>
      {acceptedCode ? (
        <View style={themed.codeBadge}>
          <Text style={themed.codeBadgeText}>{acceptedCode}</Text>
        </View>
      ) : null}
    </Pressable>
  );
}

function ReadyProposalCard({
  proposalId,
  workspaceId,
  items,
  theme,
  themed,
}: {
  proposalId: string;
  workspaceId: string;
  items: ReadonlyArray<{ id: string; title: string; note: string }>;
  theme: PluginTheme;
  themed: CardThemed;
}): ReactElement {
  const snapshot = useHubSnapshot(workspaceId);
  const acceptProposed = useRpc(acceptProposedTasksRpc);

  const [selectedIds, setSelectedIds] = useState<string[]>(() => items.map((i) => i.id));
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [localAccepted, setLocalAccepted] = useState<Record<string, string>>({});

  const storedProposal = useMemo(
    () => snapshot?.proposals.find((p) => p.id === proposalId) ?? null,
    [proposalId, snapshot?.proposals],
  );

  const acceptedCodes = useMemo(() => {
    const map: Record<string, string> = { ...localAccepted };
    if (storedProposal) {
      for (const [id, code] of Object.entries(storedProposal.createdTaskCodes)) {
        map[id] = code;
      }
      for (const id of storedProposal.acceptedItemIds) {
        if (!map[id]) map[id] = "已加";
      }
    }
    return map;
  }, [localAccepted, storedProposal]);

  const pendingItems = useMemo(
    () => items.filter((item) => !acceptedCodes[item.id]),
    [acceptedCodes, items],
  );

  const activeSelected = useMemo(
    () => selectedIds.filter((id) => !acceptedCodes[id]),
    [acceptedCodes, selectedIds],
  );

  const allPendingSelected =
    pendingItems.length > 0 && pendingItems.every((item) => activeSelected.includes(item.id));

  const handleToggleItem = useCallback((id: string) => {
    setErrorText(null);
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  }, []);

  const handleToggleAll = useCallback(() => {
    setErrorText(null);
    if (allPendingSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(pendingItems.map((i) => i.id));
    }
  }, [allPendingSelected, pendingItems]);

  const handleAccept = useCallback(() => {
    if (busy || activeSelected.length === 0) return;
    const run = async () => {
      setBusy(true);
      setErrorText(null);
      try {
        const res = await acceptProposed({
          workspaceId,
          proposalId,
          itemIds: activeSelected,
        });
        publishHubSnapshot(res.snapshot, { workspaceId });
        const updatedProp = res.snapshot.proposals.find((p) => p.id === proposalId);
        if (updatedProp) {
          setLocalAccepted(updatedProp.createdTaskCodes);
        }
      } catch (err) {
        setErrorText(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [acceptProposed, activeSelected, busy, proposalId, workspaceId]);

  const acceptedCodeList = Object.values(acceptedCodes).filter((c) => c !== "已加");
  let footerLeft: ReactElement;
  if (errorText) {
    footerLeft = <Text style={themed.errorText}>{errorText}</Text>;
  } else if (pendingItems.length === 0) {
    const suffix = acceptedCodeList.length > 0 ? `：${acceptedCodeList.join("、")}` : "";
    footerLeft = <Text style={themed.successText}>已全部加入待办{suffix}</Text>;
  } else if (acceptedCodeList.length > 0) {
    footerLeft = (
      <Text style={themed.mutedText}>
        已加 {acceptedCodeList.join("、")} · 待加 {activeSelected.length} 项
      </Text>
    );
  } else {
    footerLeft = <Text style={themed.mutedText}>已选 {activeSelected.length} 项</Text>;
  }

  return (
    <View style={themed.card}>
      <View style={themed.header}>
        <View style={styles.headerLeft}>
          <Icon name="ListTodo" size={14} color={theme.colors.foregroundMuted} />
          <Text style={themed.headerTitle}>候选待办</Text>
        </View>
        {pendingItems.length > 1 ? (
          <Pressable accessibilityRole="button" onPress={handleToggleAll} hitSlop={6}>
            <Text style={themed.headerAction}>{allPendingSelected ? "取消全选" : "全选"}</Text>
          </Pressable>
        ) : null}
      </View>

      {items.map((item) => (
        <ProposalRow
          key={item.id}
          item={item}
          checked={activeSelected.includes(item.id)}
          acceptedCode={acceptedCodes[item.id] ?? null}
          theme={theme}
          themed={themed}
          onToggle={handleToggleItem}
        />
      ))}

      <View style={themed.footer}>
        {footerLeft}
        {pendingItems.length > 0 ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy || activeSelected.length === 0}
            onPress={handleAccept}
            style={
              busy || activeSelected.length === 0 ? themed.primaryBtnDisabled : themed.primaryBtn
            }
          >
            <Text style={themed.primaryBtnText}>{busy ? "加入中…" : "加入待办"}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

export function HubProposalCard({
  item,
  theme,
}: PluginTimelineItemProps<ProposalTimelineData>): ReactElement {
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  if (item.data.state === "running") {
    return (
      <View style={themed.runningRow}>
        <Icon name="ListTodo" size={13} color={theme.colors.foregroundMuted} />
        <Text style={themed.mutedText}>正在整理候选待办…</Text>
      </View>
    );
  }

  return (
    <ReadyProposalCard
      proposalId={item.data.proposalId}
      workspaceId={item.data.workspaceId}
      items={item.data.items}
      theme={theme}
      themed={themed}
    />
  );
}

const styles = StyleSheet.create({
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  textCol: {
    flex: 1,
    gap: 2,
  },
});
