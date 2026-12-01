import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import type { PluginComposerStatusItemGroup } from "@/plugins/composer-status-items";
import {
  DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
  resolveComposerStatusLineItems,
  type ComposerStatusLinePreferences,
} from "./model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let StatusLinePreview: typeof import("./preview").StatusLinePreview;

const PLUGIN_GROUP: PluginComposerStatusItemGroup = {
  key: "plugin:meego:ticket",
  pluginId: "meego",
  itemId: "ticket",
  title: "Meego #88",
  icon: "Blocks",
  defaultLine: 1,
};

let root: Root;
let host: HTMLDivElement;

function renderPreview(
  preferences: ComposerStatusLinePreferences,
  pluginGroups: readonly PluginComposerStatusItemGroup[] = [],
): void {
  const items = resolveComposerStatusLineItems({
    pluginGroups,
    preferences: preferences.items,
  });
  act(() => {
    root.render(
      <I18nextProvider i18n={i18n}>
        <StatusLinePreview preferences={preferences} items={items} />
      </I18nextProvider>,
    );
  });
}

beforeAll(async () => {
  await page.viewport(1280, 800);
  await i18n.changeLanguage("en");
  ({ StatusLinePreview } = await import("./preview"));
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  host = document.createElement("div");
  host.style.width = "760px";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  host.remove();
  vi.unstubAllGlobals();
});

describe("StatusLinePreview", () => {
  it("renders default 1-line layout, hides duplicated composer chrome, and shows 1-decimal cache rate", () => {
    renderPreview(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES);

    expect(host.querySelector('[data-testid="composer-statusline-preview"]')).not.toBeNull();
    expect(host.querySelector('[data-testid="composer-statusline-preview-track-diff"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="composer-statusline-preview-toolbar-ring"]'),
    ).toBeNull();

    const left = host.querySelector('[data-testid="composer-statusline-preview-left"]');
    const right = host.querySelector('[data-testid="composer-statusline-preview-right"]');
    expect(
      left?.querySelector('[data-testid="composer-statusline-preview-item-cwd"]'),
    ).not.toBeNull();
    expect(
      left?.querySelector('[data-testid="composer-statusline-preview-item-branch"]'),
    ).not.toBeNull();
    expect(
      left?.querySelector('[data-testid="composer-statusline-preview-item-diff"]'),
    ).not.toBeNull();
    expect(
      left?.querySelector('[data-testid="composer-statusline-preview-item-pr"]'),
    ).not.toBeNull();

    expect(
      right?.querySelector('[data-testid="composer-statusline-preview-item-context"]'),
    ).not.toBeNull();
    expect(
      right?.querySelector('[data-testid="composer-statusline-preview-item-quota"]'),
    ).not.toBeNull();
    expect(
      right?.querySelector('[data-testid="composer-statusline-preview-item-cache"]')?.textContent,
    ).toContain("98.9%");
  });

  it("reveals duplicate diff pill and toolbar context ring when deduplication toggles are off", () => {
    renderPreview({
      ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
      hideToolbarContextRing: false,
      hideTrackDiffPill: false,
    });

    expect(
      host.querySelector('[data-testid="composer-statusline-preview-track-diff"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="composer-statusline-preview-toolbar-ring"]'),
    ).not.toBeNull();
  });

  it("renders 2-line layout with extra built-in items and plugin items in configured rows", () => {
    renderPreview(
      {
        ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
        lines: 2,
        items: [
          { key: "host", visible: true, line: 1 },
          { key: "cwd", visible: true, line: 1 },
          { key: "plugin:meego:ticket", visible: true, line: 1 },
          { key: "model", visible: true, line: 2 },
          { key: "cost", visible: true, line: 2 },
          { key: "elapsed", visible: true, line: 2 },
        ],
      },
      [PLUGIN_GROUP],
    );

    const row1 = host.querySelector('[data-testid="composer-statusline-preview-row-1"]');
    const row2 = host.querySelector('[data-testid="composer-statusline-preview-row-2"]');
    expect(row1).not.toBeNull();
    expect(row2).not.toBeNull();

    expect(
      row1?.querySelector('[data-testid="composer-statusline-preview-item-host"]'),
    ).not.toBeNull();
    expect(
      row1?.querySelector('[data-testid="composer-statusline-preview-item-plugin:meego:ticket"]')
        ?.textContent,
    ).toContain("Meego #88");
    expect(
      row2?.querySelector('[data-testid="composer-statusline-preview-item-model"]'),
    ).not.toBeNull();
    expect(
      row2?.querySelector('[data-testid="composer-statusline-preview-item-cost"]')?.textContent,
    ).toContain("$0.42");
    expect(
      row2?.querySelector('[data-testid="composer-statusline-preview-item-elapsed"]')?.textContent,
    ).toContain("1m24s");
  });

  it("shows disabled state and restores composer chrome when status line is turned off", () => {
    renderPreview({
      ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
      enabled: false,
    });

    expect(
      host.querySelector('[data-testid="composer-statusline-preview-disabled"]'),
    ).not.toBeNull();
    expect(host.querySelector('[data-testid="composer-statusline-preview-strip"]')).toBeNull();
    expect(
      host.querySelector('[data-testid="composer-statusline-preview-track-diff"]'),
    ).not.toBeNull();
    expect(
      host.querySelector('[data-testid="composer-statusline-preview-toolbar-ring"]'),
    ).not.toBeNull();
  });

  it("shows empty placeholder when enabled with all items hidden", () => {
    const allHidden = resolveComposerStatusLineItems({
      pluginGroups: [],
      preferences: [],
    }).map((item) => ({ key: item.key, visible: false, line: item.line }));

    renderPreview({
      ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
      items: allHidden,
    });

    expect(host.querySelector('[data-testid="composer-statusline-preview-empty"]')).not.toBeNull();
  });
});
