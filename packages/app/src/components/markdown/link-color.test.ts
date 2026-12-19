import { describe, expect, it } from "vitest";
import type { PluginThemeContribution } from "@getpaseo/plugin";
import { buildPluginTheme } from "@/plugins/themes/palette";
import {
  darkClaudeTheme,
  darkGhosttyTheme,
  darkMidnightTheme,
  darkNikusTheme,
  darkPureBlackTheme,
  darkTheme,
  darkZincTheme,
  lightTheme,
} from "@/styles/theme";
import { resolveMarkdownLinkColor, resolveWebLinkUnderlineColor } from "./link-color";

const MONOCHROME_DARK_PLUGIN: PluginThemeContribution = {
  id: "mono-dark",
  name: "Monochrome Dark",
  appearance: "dark",
  colors: {
    background: "#101010",
    foreground: "#fafafa",
    raised: "#161616",
    control: "#222222",
    border: "#333333",
    mutedForeground: "#a1a1aa",
    ring: "#52525b",
  },
};

const MONOCHROME_LIGHT_PLUGIN: PluginThemeContribution = {
  id: "mono-light",
  name: "Monochrome Light",
  appearance: "light",
  colors: {
    background: "#ffffff",
    foreground: "#1a1a1e",
    raised: "#fafafa",
    control: "#f4f4f5",
    border: "#e4e4e7",
    mutedForeground: "#71717a",
    ring: "#a1a1aa",
  },
};

const CHROMATIC_DARK_PLUGIN: PluginThemeContribution = {
  id: "mocha",
  name: "Catppuccin Mocha",
  appearance: "dark",
  colors: {
    background: "#1e1e2e",
    foreground: "#cdd6f4",
    raised: "#313244",
    control: "#45475a",
    border: "#45475a",
    accent: "#cba6f7",
    mutedForeground: "#a6adc8",
    ring: "#6c7086",
  },
};

const LOW_CONTRAST_PLUGIN: PluginThemeContribution = {
  id: "low-contrast",
  name: "Low Contrast Accent",
  appearance: "dark",
  colors: {
    background: "#18181b",
    foreground: "#fafafa",
    raised: "#1f1f22",
    control: "#27272a",
    border: "#3f3f46",
    accent: "#1e3a8a",
    mutedForeground: "#a1a1aa",
    ring: "#52525b",
  },
};

describe("resolveMarkdownLinkColor", () => {
  it.each([
    ["light", lightTheme],
    ["dark", darkTheme],
    ["midnight", darkMidnightTheme],
    ["claude", darkClaudeTheme],
    ["ghostty", darkGhosttyTheme],
    ["nikus", darkNikusTheme],
    ["pureBlack", darkPureBlackTheme],
  ] as const)("keeps chromatic built-in theme accentBright for %s", (_name, theme) => {
    expect(resolveMarkdownLinkColor(theme)).toBe(theme.colors.accentBright);
  });

  it("falls back to dark palette link blue for Zinc monochrome theme", () => {
    expect(darkZincTheme.colors.accentBright).toBe(darkZincTheme.colors.foreground);
    expect(resolveMarkdownLinkColor(darkZincTheme)).toBe(darkZincTheme.colors.palette.blue[400]);
  });

  it("falls back for monochrome plugin themes without an accent", () => {
    const darkPlugin = buildPluginTheme(MONOCHROME_DARK_PLUGIN);
    const lightPlugin = buildPluginTheme(MONOCHROME_LIGHT_PLUGIN);
    expect(resolveMarkdownLinkColor(darkPlugin)).toBe(darkPlugin.colors.palette.blue[400]);
    expect(resolveMarkdownLinkColor(lightPlugin)).toBe(lightPlugin.colors.palette.blue[600]);
  });

  it("keeps distinct chromatic plugin accents", () => {
    const mocha = buildPluginTheme(CHROMATIC_DARK_PLUGIN);
    expect(resolveMarkdownLinkColor(mocha)).toBe("#cba6f7");
  });

  it("falls back when a chromatic plugin accent is too dark against the page surface", () => {
    const lowContrast = buildPluginTheme(LOW_CONTRAST_PLUGIN);
    expect(resolveMarkdownLinkColor(lowContrast)).toBe(lowContrast.colors.palette.blue[400]);
  });

  it("falls back when a chromatic accent is nearly indistinguishable from body text", () => {
    const sameHueAsBody = buildPluginTheme({
      ...CHROMATIC_DARK_PLUGIN,
      colors: {
        ...CHROMATIC_DARK_PLUGIN.colors,
        foreground: "#8bd5ca",
        accent: "#8fd9ce",
      },
    });
    expect(resolveMarkdownLinkColor(sameHueAsBody)).toBe(sameHueAsBody.colors.palette.blue[400]);
  });
});

describe("resolveWebLinkUnderlineColor", () => {
  it("softens hex link colours with translucent alpha", () => {
    expect(resolveWebLinkUnderlineColor("#60a5fa")).toBe("rgba(96, 165, 250, 0.55)");
    expect(resolveWebLinkUnderlineColor("#7ccba0ff")).toBe("rgba(124, 203, 160, 0.55)");
  });

  it("falls back to color-mix for non-hex CSS colours", () => {
    expect(resolveWebLinkUnderlineColor("rgb(56, 189, 248)")).toBe(
      "color-mix(in srgb, currentColor 55%, transparent)",
    );
    expect(resolveWebLinkUnderlineColor(undefined)).toBe(
      "color-mix(in srgb, currentColor 55%, transparent)",
    );
  });
});
