import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import CircleAlert from "lucide-react-native/icons/circle-alert";
import RefreshCw from "lucide-react-native/icons/refresh-cw";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type {
  CardItemSource,
  CardResolvedSourceData,
  CardSourceItemType,
  CardTableColumn,
} from "@getpaseo/protocol/interactive-cards";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { useInteractiveCardHost } from "./context";

const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);
const ThemedRefreshIcon = withUnistyles(RefreshCw);
const ThemedAlertIcon = withUnistyles(CircleAlert);

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const warningColorMapping = (theme: Theme) => ({ color: theme.colors.statusWarning });

const MAX_SOURCE_CACHE_ENTRIES = 200;

interface CachedSourceEntry {
  resolved: CardResolvedSourceData;
  truncated: boolean;
  sourceLabel?: string;
}

const resolvedSourceCache = new Map<string, CachedSourceEntry>();
const inflightSourceRequests = new Map<string, Promise<ResolvedFetchResult>>();

type ResolvedFetchResult = { ok: true; entry: CachedSourceEntry } | { ok: false; error: string };

export function resetCardSourceCache(): void {
  resolvedSourceCache.clear();
  inflightSourceRequests.clear();
}

function setBoundedCache(key: string, value: CachedSourceEntry): void {
  if (resolvedSourceCache.has(key)) {
    resolvedSourceCache.delete(key);
  }
  resolvedSourceCache.set(key, value);
  if (resolvedSourceCache.size > MAX_SOURCE_CACHE_ENTRIES) {
    const oldest = resolvedSourceCache.keys().next().value;
    if (oldest !== undefined) {
      resolvedSourceCache.delete(oldest);
    }
  }
}

function stableSourceKey(
  serverId: string,
  agentId: string,
  itemType: CardSourceItemType,
  source: CardItemSource,
  chartType?: "bar" | "line" | "pie" | "donut",
  columns?: readonly CardTableColumn[],
): string {
  const columnKeys = columns?.map((c) => `${c.key}:${c.label}`).join(",") ?? "";
  return JSON.stringify([serverId, agentId, itemType, source, chartType ?? "", columnKeys]);
}

function clientSupportsCardSources(client: DaemonClient | null | undefined): boolean {
  if (!client) return false;
  if (typeof client.supportsInteractiveCardSources === "function") {
    return client.supportsInteractiveCardSources();
  }
  return typeof client.resolveAgentCardSource === "function";
}

async function fetchCardSourceOnce(params: {
  cacheKey: string;
  client: DaemonClient;
  agentId: string;
  itemType: CardSourceItemType;
  source: CardItemSource;
  chartType?: "bar" | "line" | "pie" | "donut";
  columns?: CardTableColumn[];
  forceRefresh: boolean;
}): Promise<ResolvedFetchResult> {
  const { cacheKey, client, agentId, itemType, source, chartType, columns, forceRefresh } = params;
  if (!forceRefresh) {
    const cached = resolvedSourceCache.get(cacheKey);
    if (cached) return { ok: true, entry: cached };
    const existing = inflightSourceRequests.get(cacheKey);
    if (existing) return existing;
  }

  const promise = client
    .resolveAgentCardSource({
      agentId,
      itemType,
      source,
      chartType,
      columns,
    })
    .then((payload): ResolvedFetchResult => {
      if (!payload.ok || !payload.resolved) {
        return { ok: false, error: payload.error ?? "Failed to load source." };
      }
      const entry: CachedSourceEntry = {
        resolved: payload.resolved,
        truncated: Boolean(payload.truncated),
        sourceLabel: payload.sourceLabel,
      };
      setBoundedCache(cacheKey, entry);
      return { ok: true, entry };
    })
    .catch(
      (err): ResolvedFetchResult => ({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      }),
    )
    .finally(() => {
      if (inflightSourceRequests.get(cacheKey) === promise) {
        inflightSourceRequests.delete(cacheKey);
      }
    });

  inflightSourceRequests.set(cacheKey, promise);
  return promise;
}

export interface UseResolvedCardSourceResult {
  status: "idle" | "loading" | "ready" | "error" | "unsupported";
  resolved: CardResolvedSourceData | null;
  truncated: boolean;
  sourceLabel?: string;
  error: string | null;
  refresh: () => void;
}

export function useResolvedCardSource(params: {
  itemType: CardSourceItemType;
  source?: CardItemSource;
  chartType?: "bar" | "line" | "pie" | "donut";
  columns?: CardTableColumn[];
}): UseResolvedCardSourceResult {
  const { itemType, source, chartType, columns } = params;
  const host = useInteractiveCardHost();
  const serverId = host?.serverId ?? "";
  const agentId = host?.agentId ?? "";
  const client = host?.client ?? null;

  // Serialize inputs into a primitive key so fresh object props never trigger refetch loops.
  const requestKey = useMemo(() => {
    if (!source || !serverId || !agentId) return null;
    return stableSourceKey(serverId, agentId, itemType, source, chartType, columns);
  }, [agentId, chartType, columns, itemType, serverId, source]);

  const latestArgsRef = useRef({ source, chartType, columns });
  latestArgsRef.current = { source, chartType, columns };

  const [refreshNonce, setRefreshNonce] = useState(0);
  const [state, setState] = useState<{
    key: string | null;
    status: "idle" | "loading" | "ready" | "error" | "unsupported";
    resolved: CardResolvedSourceData | null;
    truncated: boolean;
    sourceLabel?: string;
    error: string | null;
  }>(() => {
    if (!requestKey) {
      return { key: null, status: "idle", resolved: null, truncated: false, error: null };
    }
    const cached = resolvedSourceCache.get(requestKey);
    if (cached) {
      return {
        key: requestKey,
        status: "ready",
        resolved: cached.resolved,
        truncated: cached.truncated,
        sourceLabel: cached.sourceLabel,
        error: null,
      };
    }
    return { key: requestKey, status: "loading", resolved: null, truncated: false, error: null };
  });

  useEffect(() => {
    if (!requestKey || !latestArgsRef.current.source) {
      setState({ key: null, status: "idle", resolved: null, truncated: false, error: null });
      return;
    }
    if (!client) {
      setState({
        key: requestKey,
        status: "unsupported",
        resolved: null,
        truncated: false,
        error: null,
      });
      return;
    }
    if (!clientSupportsCardSources(client)) {
      setState({
        key: requestKey,
        status: "unsupported",
        resolved: null,
        truncated: false,
        error: null,
      });
      return;
    }

    const forceRefresh = refreshNonce > 0;
    if (!forceRefresh) {
      const cached = resolvedSourceCache.get(requestKey);
      if (cached) {
        setState({
          key: requestKey,
          status: "ready",
          resolved: cached.resolved,
          truncated: cached.truncated,
          sourceLabel: cached.sourceLabel,
          error: null,
        });
        return;
      }
    }

    let cancelled = false;
    setState((prev) =>
      prev.key === requestKey && prev.status === "ready"
        ? prev
        : { key: requestKey, status: "loading", resolved: null, truncated: false, error: null },
    );

    const activeArgs = latestArgsRef.current;
    void (async () => {
      const result = await fetchCardSourceOnce({
        cacheKey: requestKey,
        client,
        agentId,
        itemType,
        source: activeArgs.source!,
        chartType: activeArgs.chartType,
        columns: activeArgs.columns,
        forceRefresh,
      });
      if (cancelled) return;
      if (result.ok) {
        setState({
          key: requestKey,
          status: "ready",
          resolved: result.entry.resolved,
          truncated: result.entry.truncated,
          sourceLabel: result.entry.sourceLabel,
          error: null,
        });
      } else {
        setState({
          key: requestKey,
          status: "error",
          resolved: null,
          truncated: false,
          error: result.error,
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [agentId, client, itemType, refreshNonce, requestKey]);

  const refresh = useCallback(() => {
    if (requestKey) {
      resolvedSourceCache.delete(requestKey);
      setRefreshNonce((n) => n + 1);
    }
  }, [requestKey]);

  return {
    status: state.status,
    resolved: state.resolved,
    truncated: state.truncated,
    sourceLabel: state.sourceLabel,
    error: state.error,
    refresh,
  };
}

export const CardSourceMetaBar = memo(function CardSourceMetaBar({
  label,
  truncated,
  showRefresh,
  onOpenPath,
  onRefresh,
}: {
  label?: string;
  truncated?: boolean;
  showRefresh?: boolean;
  onOpenPath?: () => void;
  onRefresh?: () => void;
}) {
  const { t } = useTranslation();
  if (!label && !truncated && !showRefresh) return null;

  let labelNode = null;
  if (label && onOpenPath) {
    labelNode = (
      <PressHighlight
        onPress={onOpenPath}
        style={styles.metaLink}
        highlightStyle={styles.metaPressed}
      >
        <Text style={styles.metaLabelLink} numberOfLines={1}>
          {label}
        </Text>
      </PressHighlight>
    );
  } else if (label) {
    labelNode = (
      <Text style={styles.metaLabel} numberOfLines={1}>
        {label}
      </Text>
    );
  }

  return (
    <View style={styles.metaRow}>
      <View style={styles.metaLeft}>
        {labelNode}
        {truncated ? (
          <Text style={styles.metaBadge}>{t("interactiveCards.sourceTruncated")}</Text>
        ) : null}
      </View>
      {showRefresh && onRefresh ? (
        <PressHighlight
          onPress={onRefresh}
          accessibilityRole="button"
          accessibilityLabel={t("interactiveCards.sourceRefresh")}
          style={styles.refreshBtn}
          highlightStyle={styles.metaPressed}
          testID="interactive-card-source-refresh"
        >
          <ThemedRefreshIcon size={12} uniProps={mutedColorMapping} />
        </PressHighlight>
      ) : null}
    </View>
  );
});

export const CardSourceStatusBox = memo(function CardSourceStatusBox({
  status,
  error,
  onRetry,
}: {
  status: "loading" | "error" | "unsupported";
  error: string | null;
  onRetry: () => void;
}) {
  const { t } = useTranslation();
  if (status === "loading") {
    return (
      <View style={styles.statusRow} testID="interactive-card-source-loading">
        <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} />
        <Text style={styles.statusText}>{t("interactiveCards.sourceLoading")}</Text>
      </View>
    );
  }
  if (status === "unsupported") {
    return (
      <View style={styles.statusRow} testID="interactive-card-source-unsupported">
        <ThemedAlertIcon size={14} uniProps={warningColorMapping} />
        <Text style={styles.statusText}>{t("interactiveCards.sourceUnsupported")}</Text>
      </View>
    );
  }
  return (
    <View style={styles.errorBox} testID="interactive-card-source-error">
      <View style={styles.errorContent}>
        <ThemedAlertIcon size={14} uniProps={warningColorMapping} />
        <Text style={styles.errorText} numberOfLines={3}>
          {error ?? t("interactiveCards.sourceFailed")}
        </Text>
      </View>
      <PressHighlight
        onPress={onRetry}
        accessibilityRole="button"
        accessibilityLabel={t("interactiveCards.sourceRefresh")}
        style={styles.retryBtn}
        highlightStyle={styles.metaPressed}
        testID="interactive-card-source-retry"
      >
        <ThemedRefreshIcon size={12} uniProps={mutedColorMapping} />
        <Text style={styles.retryText}>{t("interactiveCards.sourceRefresh")}</Text>
      </PressHighlight>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  metaRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  metaLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    flex: 1,
    minWidth: 0,
  },
  metaLink: {
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: 2,
  },
  metaLabel: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  metaLabelLink: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.accent,
    flexShrink: 1,
  },
  metaBadge: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    backgroundColor: theme.colors.surface2,
    paddingHorizontal: 6,
    paddingVertical: 1,
    borderRadius: theme.borderRadius.sm,
  },
  refreshBtn: {
    padding: 4,
    borderRadius: theme.borderRadius.sm,
  },
  metaPressed: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  statusText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flex: 1,
  },
  errorBox: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  errorContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flex: 1,
    minWidth: 0,
  },
  errorText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flex: 1,
  },
  retryBtn: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 4,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
  },
  retryText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
}));
