//! The native companion's visual identity.
//!
//! The palette, type scale and spacing belong to `vn-ui`; this file is only
//! the three fields that make this window itself.

use vn_ui::theme::{Accent, Brand, Geometry, Mark};

/// The `vn-code` brand installed into the window.
pub(crate) const BRAND: Brand = Brand {
    name: "vn-code",
    tagline: "A native control room for a local DeepSeek Harness runtime.",
    accent: Accent::AZURE,
    mark: Mark::AZURE,
    geometry: Geometry::SPACIOUS,
};
