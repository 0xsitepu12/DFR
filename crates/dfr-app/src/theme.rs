//! Design tokens for a dense, dark technical dashboard, applied once at
//! startup. Values follow a standard dark-dashboard palette (dark slate
//! background, desaturated panels, semantic status colors) rather than
//! being picked ad hoc, so every screen reads as one consistent system.

use egui::{Color32, Rounding, Stroke, Visuals};

// --- Base palette ---------------------------------------------------------

pub const BACKGROUND: Color32 = Color32::from_rgb(0x0F, 0x17, 0x2A);
pub const PANEL: Color32 = Color32::from_rgb(0x1B, 0x23, 0x36);
pub const CARD: Color32 = Color32::from_rgb(0x1B, 0x23, 0x36);
pub const MUTED: Color32 = Color32::from_rgb(0x27, 0x2F, 0x42);
pub const BORDER: Color32 = Color32::from_rgb(0x47, 0x55, 0x69);
pub const FOREGROUND: Color32 = Color32::from_rgb(0xF8, 0xFA, 0xFC);
pub const MUTED_FOREGROUND: Color32 = Color32::from_rgb(0x94, 0xA3, 0xB8);

// --- Semantic status colors ----------------------------------------------

pub const STATUS_OK: Color32 = Color32::from_rgb(0x22, 0xC5, 0x5E);
pub const STATUS_WARNING: Color32 = Color32::from_rgb(0xD9, 0x7A, 0x06);
pub const STATUS_DANGER: Color32 = Color32::from_rgb(0xEF, 0x44, 0x44);
pub const ACCENT_BLUE: Color32 = Color32::from_rgb(0x1B, 0x9B, 0xF5);

// --- Phase colors (waveform plots) ---------------------------------------
//
// R / S / T follow the usual three-line convention seen on protection relay
// and DFR software, kept distinct in both hue and (where the widget allows
// it) role so meaning never depends on color alone. Ground/neutral gets a
// fourth, clearly different hue so it is never confused with a phase.

pub const PHASE_R: Color32 = Color32::from_rgb(0xD6, 0x1F, 0x1F); // red
pub const PHASE_S: Color32 = Color32::from_rgb(0xC2, 0x8A, 0x00); // amber
pub const PHASE_T: Color32 = Color32::from_rgb(0x1D, 0x4E, 0xD8); // blue
pub const GROUND: Color32 = Color32::from_rgb(0x7C, 0x3A, 0xED); // violet

// --- Waveform chart (deliberately light, like a paper/instrument trace) --
//
// Multi-trace recorder software (and the reference the chart layout was
// matched against) reads traces against a plain light background with dark
// axis text, not the app's dark dashboard chrome. These are scoped to the
// waveform card only via `chart_visuals`, everything else stays dark.

pub const CHART_BACKGROUND: Color32 = Color32::from_rgb(0xFB, 0xFC, 0xFD);
pub const CHART_TEXT: Color32 = Color32::from_rgb(0x33, 0x41, 0x55);
pub const CHART_LIMIT_LINE: Color32 = Color32::from_rgb(0xB0, 0xB8, 0xC4);
pub const CHART_CURSOR: Color32 = Color32::from_rgb(0xE1, 0x1D, 0x48);
pub const CHART_DIVIDER: Color32 = Color32::from_rgb(0xD6, 0xDE, 0xE8);

// --- Spacing scale (dense dashboard: 8-32px) ------------------------------

pub const SPACE_XS: f32 = 4.0;
pub const SPACE_SM: f32 = 8.0;
pub const SPACE_MD: f32 = 12.0;
pub const SPACE_LG: f32 = 16.0;

pub const CARD_ROUNDING: f32 = 8.0;

pub fn apply(ctx: &egui::Context) {
    let mut visuals = Visuals::dark();
    visuals.panel_fill = BACKGROUND;
    visuals.window_fill = BACKGROUND;
    visuals.extreme_bg_color = MUTED;
    visuals.faint_bg_color = MUTED;
    visuals.override_text_color = Some(FOREGROUND);

    visuals.widgets.noninteractive.bg_fill = PANEL;
    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0_f32, BORDER);
    visuals.widgets.inactive.bg_fill = MUTED;
    visuals.widgets.hovered.bg_fill = BORDER;
    visuals.widgets.active.bg_fill = BORDER;

    visuals.selection.bg_fill = STATUS_OK.linear_multiply(0.5);
    visuals.window_rounding = Rounding::same(CARD_ROUNDING);
    visuals.menu_rounding = Rounding::same(CARD_ROUNDING);

    ctx.set_visuals(visuals);

    let mut style = (*ctx.style()).clone();
    style.spacing.item_spacing = egui::vec2(SPACE_SM, SPACE_SM);
    style.spacing.window_margin = egui::Margin::same(SPACE_MD);
    ctx.set_style(style);
}

/// A card-style frame: subtly elevated panel with rounded corners, used to
/// group related controls or to present a result so it reads as one unit
/// rather than a loose stack of widgets.
pub fn card() -> egui::Frame {
    egui::Frame::none()
        .fill(CARD)
        .stroke(Stroke::new(1.0_f32, blend(BORDER, ACCENT_BLUE, 0.22)))
        .rounding(Rounding::same(CARD_ROUNDING))
        .inner_margin(SPACE_MD)
}

/// A lightly tinted result card with a semantic border color.
pub fn status_card(accent: Color32) -> egui::Frame {
    egui::Frame::none()
        .fill(blend(CARD, accent, 0.14))
        .stroke(Stroke::new(1.0_f32, blend(BORDER, accent, 0.48)))
        .rounding(Rounding::same(CARD_ROUNDING))
        .inner_margin(SPACE_MD)
}

fn blend(base: Color32, accent: Color32, amount: f32) -> Color32 {
    let mix = |start: u8, end: u8| {
        (start as f32 * (1.0 - amount) + end as f32 * amount).round() as u8
    };
    Color32::from_rgb(
        mix(base.r(), accent.r()),
        mix(base.g(), accent.g()),
        mix(base.b(), accent.b()),
    )
}

/// A small filled circle used as a status dot. Always pair it with a text
/// label — the dot alone must never be the only carrier of meaning.
pub fn status_dot(ui: &mut egui::Ui, color: Color32) {
    let size = egui::vec2(10.0, 10.0);
    let (rect, _) = ui.allocate_exact_size(size, egui::Sense::hover());
    ui.painter()
        .circle_filled(rect.center(), size.x / 2.0, color);
}

/// Switches a `Ui`'s visuals to the light chart palette for the duration of
/// `add_contents`. `egui_plot` draws its own background, grid lines and
/// axis tick text from the ambient `Visuals` (`extreme_bg_color` and
/// `text_color()`), so overriding those here is what actually makes the
/// waveform area render light while the rest of the app stays dark —
/// there is no plot-level "theme" to set directly.
pub fn chart_visuals(ui: &mut egui::Ui, add_contents: impl FnOnce(&mut egui::Ui)) {
    ui.scope(|ui| {
        let visuals = ui.visuals_mut();
        visuals.extreme_bg_color = CHART_BACKGROUND;
        visuals.override_text_color = Some(CHART_TEXT);
        visuals.widgets.noninteractive.bg_stroke = Stroke::NONE;
        add_contents(ui);
    });
}
