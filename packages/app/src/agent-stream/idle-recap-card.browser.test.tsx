import { PortalProvider } from "@gorhom/portal";
import type { AgentIdleRecapPayload } from "@getpaseo/protocol/messages";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { IdleRecapCard } from "./idle-recap-card";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const RECAP_WITH_STEPS: AgentIdleRecapPayload = {
  summary: "Added idle recap storage, projection, and settings toggles.",
  nextSteps: ["Run unit tests", "Verify live 6768 daemon"],
  generatedAt: "2026-11-30T10:00:00.000Z",
  basedOnActivityAt: "2026-11-30T06:00:00.000Z",
};

const ZH_RECAP: AgentIdleRecapPayload = {
  summary: "已完成配置结构和后端任务迁移，等待前端验收。",
  generatedAt: "2026-11-30T10:00:00.000Z",
  basedOnActivityAt: "2026-11-30T06:00:00.000Z",
};

const noop = () => undefined;

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "880px";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
});

describe("IdleRecapCard", () => {
  it("renders summary and next steps and triggers onDismiss", async () => {
    const onDismiss = vi.fn();
    act(() =>
      root.render(
        <PortalProvider>
          <IdleRecapCard recap={RECAP_WITH_STEPS} onDismiss={onDismiss} />
        </PortalProvider>,
      ),
    );

    await expect.element(page.getByText("Session recap")).toBeVisible();
    await expect
      .element(page.getByText("Added idle recap storage, projection, and settings toggles."))
      .toBeVisible();
    await expect.element(page.getByText("Run unit tests")).toBeVisible();
    await expect.element(page.getByText("Verify live 6768 daemon")).toBeVisible();

    await page.getByTestId("idle-recap-dismiss").click();
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("localizes header in Simplified Chinese and omits next steps when absent", async () => {
    await i18n.changeLanguage("zh-CN");
    act(() =>
      root.render(
        <PortalProvider>
          <IdleRecapCard recap={ZH_RECAP} onDismiss={noop} />
        </PortalProvider>,
      ),
    );

    await expect.element(page.getByText("会话回顾")).toBeVisible();
    await expect
      .element(page.getByText("已完成配置结构和后端任务迁移，等待前端验收。"))
      .toBeVisible();
    expect(host.querySelector('[data-testid="idle-recap-next-steps"]')).toBeNull();
  });
});
