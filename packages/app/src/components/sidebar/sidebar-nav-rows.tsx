import { router, usePathname } from "expo-router";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import MoreHorizontal from "lucide-react-native/icons/ellipsis";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  Text,
  View,
  useWindowDimensions,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  SidebarHeaderRow,
  SidebarHeaderRowInMenuContext,
} from "@/components/sidebar/sidebar-header-row";
import {
  partitionSidebarNavItems,
  resolveDefaultSidebarNavMaxHeight,
  resolveEffectiveSidebarNavMaxHeight,
  resolveSidebarNavBounds,
  resolveSidebarNavMetrics,
  resolveUnitRowHeight,
} from "@/components/sidebar/sidebar-nav-overflow-layout";
import {
  useSidebarNavSectionContext,
  type SidebarNavLayoutSnapshot,
} from "@/components/sidebar/sidebar-nav-section-context";
import { controlSizingForLayout } from "@/components/ui/control-geometry";
import { DensityIcon } from "@/components/ui/density-icon";
import { MenuRoot, MenuSurface, useMenuContext } from "@/components/ui/menu";
import { useIsCompactFormFactor } from "@/constants/layout";
import { PluginSidebarItem } from "@/plugins/sidebar-items";
import { canCreateWorktreeForProjectKind } from "@/projects/host-projects";
import { selectHostFeature } from "@/runtime/host-features";
import { shownSidebarItems, useSidebarArrangement, type PluginSidebarNavItem } from "@/sidebar-nav";
import { useActiveWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore } from "@/stores/session-store";
import { selectWorkspace } from "@/stores/session-store-hooks/selectors";
import { buildNewWorkspaceRoute } from "@/utils/host-routes";

import { useSidebarNavLayoutStore } from "@/stores/sidebar-nav-layout-store";
import { buildPluginSurfaceRoute } from "@/plugins/routes";

/** The top-level plugin items the user keeps visible, in display order. */
export function useVisibleSidebarNavItems() {
  const { arrangement } = useSidebarArrangement("wide");
  return useMemo(() => shownSidebarItems(arrangement.header), [arrangement]);
}

function isSidebarNavItemActive(item: PluginSidebarNavItem, pathname: string): boolean {
  if (item.group.kind === "legacy") {
    const identity = { kind: "sidebar", id: item.group.contributionId } as const;
    return item.group.targets.some(
      (candidate) =>
        pathname ===
        buildPluginSurfaceRoute(candidate.plugin.serverId, item.group.pluginId, identity),
    );
  }
  return false;
}

const MeasuredNavItem = memo(function MeasuredNavItem({
  itemKey,
  onMeasure,
  children,
}: {
  itemKey: string;
  onMeasure: (key: string, height: number) => void;
  children: ReactNode;
}) {
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => {
      const nextHeight = Math.ceil(event.nativeEvent.layout.height);
      onMeasure(itemKey, nextHeight);
    },
    [itemKey, onMeasure],
  );

  return (
    <View collapsable={false} onLayout={handleLayout}>
      {children}
    </View>
  );
});

/**
 * Top-level sidebar navigation, ordered and filtered by the user's
 * `sidebarNavItems` preference. Caps height to the user's dragged height (or a
 * sensible default) and moves remaining items into a secondary "More" menu so
 * long plugin lists never crowd out workspaces.
 */
export function SidebarNavRows({
  items: visibleItems,
  style,
  onBeforeNavigate,
  inline,
  testID,
}: {
  items: readonly PluginSidebarNavItem[];
  style?: StyleProp<ViewStyle>;
  onBeforeNavigate?: () => void;
  inline?: boolean;
  testID?: string;
}) {
  const compact = useIsCompactFormFactor();
  const { height: windowHeight } = useWindowDimensions();
  const preferredMaxHeight = useSidebarNavLayoutStore((state) => state.maxHeight);
  const sectionContext = useSidebarNavSectionContext();
  const dragHeight = sectionContext?.dragHeight ?? null;

  const groupRef = useRef<View | null>(null);
  const [measuredHeights, setMeasuredHeights] = useState<Record<string, number>>({});
  const [measuredTriggerHeight, setMeasuredTriggerHeight] = useState<number | null>(null);
  const [overflowOpen, setOverflowOpen] = useState(false);

  const handleMeasureItem = useCallback((key: string, height: number) => {
    setMeasuredHeights((current) => {
      if (current[key] === height) return current;
      return { ...current, [key]: height };
    });
  }, []);

  const handleMeasureTrigger = useCallback((height: number) => {
    setMeasuredTriggerHeight((current) => (current === height ? current : height));
  }, []);

  const handleDragStart = useCallback(() => {
    setOverflowOpen(false);
  }, []);

  const itemKeys = useMemo(() => visibleItems.map((item) => item.key), [visibleItems]);
  const touchSized = controlSizingForLayout(compact) === "touch";
  const metrics = useMemo(
    () => resolveSidebarNavMetrics({ compact, touchSized }),
    [compact, touchSized],
  );
  const unitRowHeight = useMemo(
    () =>
      resolveUnitRowHeight({
        itemKeys,
        measuredHeights,
        defaultRowHeight: metrics.defaultRowHeight,
      }),
    [itemKeys, measuredHeights, metrics.defaultRowHeight],
  );
  const overflowTriggerHeight = measuredTriggerHeight ?? unitRowHeight;
  const minHeight = metrics.paddingTop + overflowTriggerHeight + metrics.paddingBottom;
  const defaultMaxHeight = resolveDefaultSidebarNavMaxHeight({
    unitRowHeight,
    slotCount: metrics.defaultSlotCount,
    rowGap: metrics.rowGap,
    paddingTop: metrics.paddingTop,
    paddingBottom: metrics.paddingBottom,
  });

  // First pass to know full content height for viewport/drag bounds.
  const fullPartition = useMemo(
    () =>
      partitionSidebarNavItems({
        itemKeys,
        measuredHeights,
        defaultRowHeight: unitRowHeight,
        rowGap: metrics.rowGap,
        paddingTop: metrics.paddingTop,
        paddingBottom: metrics.paddingBottom,
        overflowTriggerHeight,
        maxHeight: Number.POSITIVE_INFINITY,
      }),
    [
      itemKeys,
      measuredHeights,
      metrics.paddingBottom,
      metrics.paddingTop,
      metrics.rowGap,
      overflowTriggerHeight,
      unitRowHeight,
    ],
  );

  const bounds = useMemo(
    () =>
      resolveSidebarNavBounds({
        viewportHeight: windowHeight,
        fullContentHeight: fullPartition.fullContentHeight,
        minHeight,
      }),
    [fullPartition.fullContentHeight, minHeight, windowHeight],
  );

  const effectiveMaxHeight =
    dragHeight !== null
      ? Math.max(bounds.minHeight, Math.min(bounds.maxDragHeight, dragHeight))
      : resolveEffectiveSidebarNavMaxHeight({
          preferredMaxHeight,
          defaultMaxHeight,
          minHeight: bounds.minHeight,
          viewportMaxHeight: bounds.viewportMaxHeight,
        });

  const partition = useMemo(
    () =>
      partitionSidebarNavItems({
        itemKeys,
        measuredHeights,
        defaultRowHeight: unitRowHeight,
        rowGap: metrics.rowGap,
        paddingTop: metrics.paddingTop,
        paddingBottom: metrics.paddingBottom,
        overflowTriggerHeight,
        maxHeight: effectiveMaxHeight,
      }),
    [
      effectiveMaxHeight,
      itemKeys,
      measuredHeights,
      metrics.paddingBottom,
      metrics.paddingTop,
      metrics.rowGap,
      overflowTriggerHeight,
      unitRowHeight,
    ],
  );

  const inlineItems = useMemo(
    () => visibleItems.slice(0, partition.visibleCount),
    [partition.visibleCount, visibleItems],
  );
  const overflowItems = useMemo(
    () => visibleItems.slice(partition.visibleCount),
    [partition.visibleCount, visibleItems],
  );

  useEffect(() => {
    if (overflowItems.length === 0 && overflowOpen) {
      setOverflowOpen(false);
    }
  }, [overflowItems.length, overflowOpen]);

  // Publish the latest layout metrics synchronously so resize drags always read fresh bounds.
  if (sectionContext) {
    const snapshot: SidebarNavLayoutSnapshot = {
      minHeight: bounds.minHeight,
      maxDragHeight: bounds.maxDragHeight,
      fittedHeight: partition.fittedHeight,
      resolveCommitHeight: (clampedHeight) => {
        const committed = partitionSidebarNavItems({
          itemKeys,
          measuredHeights,
          defaultRowHeight: unitRowHeight,
          rowGap: metrics.rowGap,
          paddingTop: metrics.paddingTop,
          paddingBottom: metrics.paddingBottom,
          overflowTriggerHeight,
          maxHeight: clampedHeight,
        });
        return committed.overflowCount === 0 ? committed.fullContentHeight : committed.fittedHeight;
      },
      onDragStart: handleDragStart,
    };
    sectionContext.snapshotRef.current = snapshot;
  }

  if (visibleItems.length === 0) return null;

  const renderedInlineRows = inlineItems.map((item) => (
    <MeasuredNavItem key={item.key} itemKey={item.key} onMeasure={handleMeasureItem}>
      <PluginSidebarItem
        group={item.group}
        section="header"
        presentation={inline ? "inline" : "row"}
        fallbackAnchorRef={groupRef}
        onBeforeNavigate={onBeforeNavigate}
      />
    </MeasuredNavItem>
  ));

  const overflowTrigger =
    overflowItems.length > 0 ? (
      <SidebarNavOverflowMenu
        items={overflowItems}
        open={overflowOpen}
        onOpenChange={setOverflowOpen}
        onBeforeNavigate={onBeforeNavigate}
        onMeasureTrigger={handleMeasureTrigger}
      />
    ) : null;

  return (
    <View ref={groupRef} collapsable={false} style={style} testID={testID}>
      {renderedInlineRows}
      {overflowTrigger}
    </View>
  );
}

function SidebarNavOverflowMenu({
  items,
  open,
  onOpenChange,
  onBeforeNavigate,
  onMeasureTrigger,
}: {
  items: readonly PluginSidebarNavItem[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onBeforeNavigate?: () => void;
  onMeasureTrigger: (height: number) => void;
}) {
  const { t } = useTranslation();
  const pathname = usePathname();
  const overflowListRef = useRef<View | null>(null);

  const hasActiveItem = useMemo(
    () => items.some((item) => isSidebarNavItemActive(item, pathname)),
    [items, pathname],
  );

  const handleToggle = useCallback(() => {
    onOpenChange(!open);
  }, [onOpenChange, open]);

  const handleOverflowBeforeNavigate = useCallback(() => {
    onOpenChange(false);
    onBeforeNavigate?.();
  }, [onBeforeNavigate, onOpenChange]);

  const handleTriggerLayout = useCallback(
    (event: LayoutChangeEvent) => {
      onMeasureTrigger(Math.ceil(event.nativeEvent.layout.height));
    },
    [onMeasureTrigger],
  );

  return (
    <MenuRoot compactMode="sheet" open={open} onOpenChange={onOpenChange}>
      <SidebarNavOverflowTriggerRow
        count={items.length}
        open={open}
        hasActiveItem={hasActiveItem}
        onPress={handleToggle}
        onLayout={handleTriggerLayout}
      />
      <MenuSurface
        side="right"
        align="start"
        offset={8}
        minWidth={220}
        maxWidth={300}
        maxHeight={440}
        scrollable
        sheetTitle={t("sidebar.nav.more")}
        testID="sidebar-nav-overflow-menu"
      >
        <SidebarHeaderRowInMenuContext.Provider value={true}>
          <View ref={overflowListRef} collapsable={false} style={styles.overflowMenuList}>
            {items.map((item) => (
              <PluginSidebarItem
                key={item.key}
                group={item.group}
                section="header"
                fallbackAnchorRef={overflowListRef}
                onBeforeNavigate={handleOverflowBeforeNavigate}
              />
            ))}
          </View>
        </SidebarHeaderRowInMenuContext.Provider>
      </MenuSurface>
    </MenuRoot>
  );
}

function SidebarNavOverflowTriggerRow({
  count,
  open,
  hasActiveItem,
  onPress,
  onLayout,
}: {
  count: number;
  open: boolean;
  hasActiveItem: boolean;
  onPress: () => void;
  onLayout: (event: LayoutChangeEvent) => void;
}) {
  const { t } = useTranslation();
  const { triggerRef } = useMenuContext("SidebarNavOverflowTriggerRow");

  const setTriggerNode = useCallback(
    (node: View | null) => {
      Object.assign(triggerRef, { current: node });
    },
    [triggerRef],
  );

  const trailing = useMemo(
    () => (
      <View style={styles.overflowTrailing}>
        {hasActiveItem ? <View style={styles.overflowActiveDot} /> : null}
        <Text style={[styles.overflowCount, open && styles.overflowCountActive]}>{count}</Text>
        <DensityIcon
          icon={ChevronRight}
          size="xs"
          color={open ? "foreground" : "foregroundMuted"}
        />
      </View>
    ),
    [count, hasActiveItem, open],
  );

  return (
    <View collapsable={false} onLayout={onLayout}>
      <SidebarHeaderRow
        rowRef={setTriggerNode}
        icon={MoreHorizontal}
        label={t("sidebar.nav.more")}
        accessibilityLabel={t("sidebar.nav.moreAccessibility", { count })}
        onPress={onPress}
        isActive={open}
        expanded={open}
        variant="compact"
        trailing={trailing}
        testID="sidebar-nav-overflow-trigger"
      />
    </View>
  );
}

export function resolveOpenNewWorkspaceRoute(
  sessionState: ReturnType<typeof useSessionStore.getState>,
  serverId: string | null,
  workspaceId: string | null,
) {
  if (!serverId) {
    return buildNewWorkspaceRoute();
  }

  const activeWorkspace = selectWorkspace(sessionState, serverId, workspaceId);
  // The next workspace starts where the active one is: with no project when it has none.
  if (activeWorkspace?.projectId === null) {
    const noProject = selectHostFeature(sessionState, serverId, "projectlessWorkspaces");
    return buildNewWorkspaceRoute({ serverId, noProject });
  }
  if (!activeWorkspace?.projectId || !activeWorkspace.projectRootPath) {
    return buildNewWorkspaceRoute({ serverId });
  }
  const supportsWorkspaceMultiplicity = selectHostFeature(
    sessionState,
    serverId,
    "workspaceMultiplicity",
  );
  if (
    !supportsWorkspaceMultiplicity &&
    !canCreateWorktreeForProjectKind(activeWorkspace.projectKind)
  ) {
    return buildNewWorkspaceRoute({ serverId });
  }
  return buildNewWorkspaceRoute({
    serverId,
    sourceDirectory: activeWorkspace.projectRootPath,
    projectId: activeWorkspace.projectId,
  });
}

/**
 * Opens New workspace in the active workspace's project when its host can make another one, or
 * with no project when the active workspace has none.
 */
export function useOpenNewWorkspace(onBeforeNavigate?: () => void): () => void {
  const activeWorkspaceSelection = useActiveWorkspaceSelection();
  const activeWorkspaceServerId = activeWorkspaceSelection?.serverId ?? null;
  const activeWorkspaceId = activeWorkspaceSelection?.workspaceId ?? null;

  return useCallback(() => {
    onBeforeNavigate?.();
    router.navigate(
      resolveOpenNewWorkspaceRoute(
        useSessionStore.getState(),
        activeWorkspaceServerId,
        activeWorkspaceId,
      ),
    );
  }, [activeWorkspaceId, activeWorkspaceServerId, onBeforeNavigate]);
}

const styles = StyleSheet.create((theme) => ({
  overflowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  overflowActiveDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: theme.colors.accent,
  },
  overflowCount: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    fontVariant: ["tabular-nums"],
  },
  overflowCountActive: {
    color: theme.colors.foreground,
  },
  overflowMenuList: {
    gap: 2,
  },
}));
