//! The native companion's visual identity.
//!
//! The palette, type scale and spacing belong to `vn-ui`; this file is only
//! the three fields that make this window itself, plus the one correction the
//! shared theme leaves open.

use egui::Context;
use vn_ui::theme::{Accent, Brand, Geometry, Mark, palette};

/// The `vn-code` brand installed into the window.
pub(crate) const BRAND: Brand = Brand {
    name: "vn-code",
    tagline: "A native control room for a local DeepSeek Harness runtime.",
    accent: Accent::AZURE,
    mark: Mark::AZURE,
    geometry: Geometry::SPACIOUS,
};

/// Replace egui's default grey optional fills with the palette's surfaces.
///
/// `vn-ui` applies its palette to `WidgetVisuals::bg_fill` but leaves
/// `weak_bg_fill` at egui's built-in grey (230 in light mode). Every plain
/// `ui.button` paints that fill, which is the grey strip behind Log, Setup,
/// Clear and the other secondary controls. The primary buttons carry an
/// explicit accent fill and are unaffected. Re-state the optional fills from
/// the palette after the theme is applied; this runs every frame because the
/// chrome re-applies the shared theme whenever the palette changes.
pub(crate) fn apply_controls(ctx: &Context) {
    let palette = palette(ctx);
    let border = egui::Stroke::new(1.0, palette.border_2);
    ctx.all_styles_mut(|style| {
        let widgets = &mut style.visuals.widgets;
        widgets.noninteractive.weak_bg_fill = palette.surface;
        widgets.inactive.weak_bg_fill = palette.surface_2;
        widgets.inactive.bg_stroke = border;
        widgets.hovered.weak_bg_fill = palette.surface_3;
        widgets.active.weak_bg_fill = palette.surface_3;
        widgets.open.weak_bg_fill = palette.surface_3;
    });
}
