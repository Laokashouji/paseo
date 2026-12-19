import type { Theme } from "@/styles/theme";
import { contrastRatio, hexColorWithAlpha, parseHexColor } from "@/utils/color";

// Perceptual thresholds in OKLab for deciding whether a theme's `accentBright`
// reads as distinct link ink against the theme's body text and page surface.
const MIN_LINK_SURFACE_CONTRAST = 3;
const MIN_LINK_CHROMA = 0.035;
const MIN_LINK_TEXT_DISTANCE = 0.06;

const WEB_LINK_UNDERLINE_ALPHA = 0.55;
const WEB_LINK_UNDERLINE_FALLBACK = "color-mix(in srgb, currentColor 55%, transparent)";

interface Oklab {
  L: number;
  a: number;
  b: number;
}

function stripHexAlpha(hex: string): string {
  if (/^#[0-9a-fA-F]{4}$/.test(hex)) return hex.slice(0, 4);
  if (/^#[0-9a-fA-F]{8}$/.test(hex)) return hex.slice(0, 7);
  return hex;
}

function srgbToLinear(channel: number): number {
  return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
}

function hexToOklab(hex: string): Oklab | null {
  const rgb = parseHexColor(stripHexAlpha(hex));
  if (!rgb) return null;
  const r = srgbToLinear(rgb[0]);
  const g = srgbToLinear(rgb[1]);
  const b = srgbToLinear(rgb[2]);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return {
    L: 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    a: 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    b: 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  };
}

function oklabDistance(first: Oklab, second: Oklab): number {
  return Math.hypot(first.L - second.L, first.a - second.a, first.b - second.b);
}

/**
 * Resolves the ink colour for Markdown links in `theme`.
 *
 * Chromatic themes keep their own `accentBright`. Monochrome themes (such as Zinc or plugin themes
 * without an accent), accents nearly indistinguishable from body text, and accents that fail
 * minimum readability against `surface0` fall back to the palette's link blue so links stay
 * immediately recognizable.
 */
export function resolveMarkdownLinkColor(theme: Theme): string {
  const candidate = theme.colors.accentBright;
  const foreground = theme.colors.foreground;
  const surface = theme.colors.surface0;
  const fallback =
    theme.colorScheme === "light" ? theme.colors.palette.blue[600] : theme.colors.palette.blue[400];

  const candidateLab = hexToOklab(candidate);
  const foregroundLab = hexToOklab(foreground);
  if (!candidateLab || !foregroundLab || !parseHexColor(stripHexAlpha(surface))) {
    return candidate;
  }

  const chroma = Math.hypot(candidateLab.a, candidateLab.b);
  if (chroma < MIN_LINK_CHROMA) {
    return fallback;
  }
  if (oklabDistance(candidateLab, foregroundLab) < MIN_LINK_TEXT_DISTANCE) {
    return fallback;
  }
  if (contrastRatio(candidate, surface) < MIN_LINK_SURFACE_CONTRAST) {
    return fallback;
  }
  return candidate;
}

/** Soft resting underline colour for web/desktop links; hover restores full `currentColor`. */
export function resolveWebLinkUnderlineColor(color: string | undefined): string {
  if (!color) return WEB_LINK_UNDERLINE_FALLBACK;
  const opaque = stripHexAlpha(color);
  if (!parseHexColor(opaque)) {
    return WEB_LINK_UNDERLINE_FALLBACK;
  }
  return hexColorWithAlpha(opaque, WEB_LINK_UNDERLINE_ALPHA);
}
