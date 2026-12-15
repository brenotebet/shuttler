export const PRIMARY_COLOR = '#16a34a';   // green-700 — readable on white
export const PRIMARY_LIGHT = '#4ADE80';   // lime accent for backgrounds/badges
export const BACKGROUND_COLOR = '#FFFFFF';
export const CARD_BACKGROUND = '#F8FAFC';
export const SURFACE_COLOR = '#F1F5F9';
export const TEXT_PRIMARY = '#0F172A';
export const TEXT_SECONDARY = '#64748B';
// Realigned from #ef4444 to #dc2626 — the shade that was already hardcoded
// at every actual "danger" call site (delete/remove buttons, error text)
// while this token itself sat mostly unused. Same value, one name now.
export const DANGER_COLOR = '#dc2626';

export const WHITE = '#FFFFFF';
export const BLACK = '#000000';

// Neutral gray scale (Tailwind's "gray", distinct from the slate-based
// TEXT_SECONDARY/SURFACE_COLOR above) — this is the scale that was actually
// being retyped ad hoc across dozens of screens. Naming the values already
// in use doesn't change how anything looks, it just gives them one source.
export const GRAY_50 = '#f9fafb';
export const GRAY_100 = '#f3f4f6';
export const GRAY_200 = '#e5e7eb';
export const GRAY_300 = '#d1d5db';
export const GRAY_400 = '#9ca3af';
export const GRAY_500 = '#6b7280';
export const GRAY_600 = '#4b5563';
export const GRAY_700 = '#374151';
export const GRAY_800 = '#1f2937';
export const GRAY_900 = '#111827';

// Slate-scale border color — already the de facto standard for tab-bar and
// header dividers across the app; naming it stops it being retyped ad hoc.
export const BORDER_COLOR = '#E2E8F0';

// Status colors. These name the Tailwind green / amber / red shades that were
// retyped as hex literals across the app's badges, banners and status text.
// They mean "success", "warning" and "danger" and never change with the org's
// brand color (useOrgTheme().primaryColor), so a blue or purple org still
// shows green for "verified", amber for "filling up" and red for "full".
//   *_COLOR       icons, dots and text on white
//   *_BG          light banner background
//   *_BG_STRONG   badge and chip background (one step darker than *_BG)
//   *_BORDER      banner and badge outline
//   *_DARK        text and icons on a tinted background; toast fills
export const SUCCESS_COLOR = '#16a34a';
export const SUCCESS_BG = '#dcfce7';
export const SUCCESS_BG_SUBTLE = '#f0fdf4';
export const SUCCESS_BORDER = '#bbf7d0';
export const SUCCESS_DARK = '#166534';

export const WARNING_COLOR = '#d97706';
// Brighter amber for small fills (dots, rating stars, notification badges).
export const WARNING_ACCENT = '#f59e0b';
// Amber text that stays readable on white (hints, "No stops yet").
export const WARNING_TEXT = '#b45309';
export const WARNING_BG = '#fffbeb';
export const WARNING_BG_STRONG = '#fef3c7';
export const WARNING_BORDER = '#fcd34d';
export const WARNING_DARK = '#92400e';

// DANGER_COLOR (above) covers icons, buttons and error text on white.
export const DANGER_BG = '#fef2f2';
export const DANGER_BG_STRONG = '#fee2e2';
export const DANGER_BORDER = '#fecaca';
export const DANGER_DARK = '#991b1b';
