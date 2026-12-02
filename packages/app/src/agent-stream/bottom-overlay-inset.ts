export const STREAM_CONTENT_PADDING_BOTTOM = 16;

export function resolveBottomOverlayTailInset({
  requiredTailClearance,
  existingTailSpacing,
}: {
  requiredTailClearance: number;
  existingTailSpacing: number;
}): number {
  return Math.max(0, requiredTailClearance - existingTailSpacing);
}

export function resolveLiveAuxiliaryBottomOverlayInset({
  hasTurnFooter,
  hasPendingPermissions,
  hasIdleRecap,
  turnFooterBottomSpacing,
  bottomOverlayTailClearance,
  idleRecapBottomOverlayTailClearance,
}: {
  hasTurnFooter: boolean;
  hasPendingPermissions: boolean;
  hasIdleRecap: boolean;
  turnFooterBottomSpacing: number;
  bottomOverlayTailClearance: number;
  idleRecapBottomOverlayTailClearance?: number;
}): number {
  // 会话回顾卡片本身紧贴在底部，按实际可见 pill 预留并扣除滚动容器自带的底部 padding，避免下方留白过大。
  if (hasIdleRecap && !hasPendingPermissions) {
    return resolveBottomOverlayTailInset({
      requiredTailClearance: idleRecapBottomOverlayTailClearance ?? bottomOverlayTailClearance,
      existingTailSpacing: STREAM_CONTENT_PADDING_BOTTOM,
    });
  }
  const existingTailSpacing = hasTurnFooter && !hasPendingPermissions ? turnFooterBottomSpacing : 0;
  return resolveBottomOverlayTailInset({
    requiredTailClearance: bottomOverlayTailClearance,
    existingTailSpacing,
  });
}
