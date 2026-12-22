//! The Comms mockup's typefaces, exposed as exact weight/size font families.
//!
//! The HTML uses the Windows faces `Segoe UI Variable Text` and `Cascadia Mono`.
//! They are system fonts, not redistributed here: the module loads them from
//! the Windows font directory (or from `VNCODE_SANS_FONT` / `VNCODE_MONO_FONT`)
//! and falls back to vn-ui's Inter/JetBrains faces when either is unavailable.
//!
//! Segoe UI Variable is a variable font. egui can select its `wght` and `opsz`
//! axes through a `FontTweak`, so every mockup weight (400, 500, 550, 600, 620,
//! 640, 650) and each used text size gets its own named family. The optical
//! size follows the CSS `font-optical-sizing: auto` behaviour: it tracks the
//! font size, clamped to the font's 5–36 range.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};

use egui::epaint::text::VariationCoords;
use egui::{FontData, FontDefinitions, FontFamily, FontId, FontTweak};

const SANS_SIZES: [u16; 5] = [120, 125, 130, 140, 280];
const SANS_WEIGHTS: [u16; 7] = [400, 500, 550, 600, 620, 640, 650];
const MONO_SIZES: [u16; 1] = [120];
const MONO_WEIGHTS: [u16; 3] = [400, 600, 650];

static SANS_ACTIVE: AtomicBool = AtomicBool::new(false);
static MONO_ACTIVE: AtomicBool = AtomicBool::new(false);

struct FontIds {
    sans: Vec<(u16, u16, FontId)>,
    mono: Vec<(u16, u16, FontId)>,
}

static IDS: OnceLock<FontIds> = OnceLock::new();

fn family_name(kind: &str, size_tenths: u16, weight: u16) -> String {
    format!("ledger-{kind}-{size_tenths}-{weight}")
}

fn ids() -> &'static FontIds {
    IDS.get_or_init(|| FontIds {
        sans: SANS_SIZES
            .iter()
            .flat_map(|size| {
                SANS_WEIGHTS.iter().map(move |weight| {
                    let name = family_name("sans", *size, *weight);
                    (
                        *size,
                        *weight,
                        FontId::new(
                            f32::from(*size) / 10.0,
                            FontFamily::Name(Arc::from(name.as_str())),
                        ),
                    )
                })
            })
            .collect(),
        mono: MONO_SIZES
            .iter()
            .flat_map(|size| {
                MONO_WEIGHTS.iter().map(move |weight| {
                    let name = family_name("mono", *size, *weight);
                    (
                        *size,
                        *weight,
                        FontId::new(
                            f32::from(*size) / 10.0,
                            FontFamily::Name(Arc::from(name.as_str())),
                        ),
                    )
                })
            })
            .collect(),
    })
}

fn lookup(entries: &[(u16, u16, FontId)], size: f32, weight: u16) -> Option<&FontId> {
    let tenths = (size * 10.0).round() as u16;
    entries
        .iter()
        .find(|(entry_size, entry_weight, _)| *entry_size == tenths && *entry_weight == weight)
        .map(|(_, _, id)| id)
}

/// The mockup's Segoe UI Variable Text at an exact CSS weight and size.
pub(crate) fn sans(size: f32, weight: u16) -> FontId {
    if SANS_ACTIVE.load(Ordering::Relaxed)
        && let Some(id) = lookup(&ids().sans, size, weight)
    {
        return id.clone();
    }
    FontId::new(
        size,
        if weight >= 600 {
            vn_ui::fonts::semibold()
        } else {
            FontFamily::Proportional
        },
    )
}

/// The mockup's Cascadia Mono at an exact CSS weight and size.
pub(crate) fn mono(size: f32, weight: u16) -> FontId {
    if MONO_ACTIVE.load(Ordering::Relaxed)
        && let Some(id) = lookup(&ids().mono, size, weight)
    {
        return id.clone();
    }
    FontId::new(size, FontFamily::Monospace)
}

type Blob = Arc<dyn AsRef<[u8]> + Send + Sync>;

fn env_font(name: &str) -> Option<Vec<u8>> {
    std::env::var_os(name)
        .filter(|path| !path.is_empty())
        .and_then(|path| std::fs::read(PathBuf::from(path)).ok())
}

fn windows_font_dir() -> Option<PathBuf> {
    std::env::var_os("WINDIR")
        .or_else(|| std::env::var_os("SystemRoot"))
        .map(PathBuf::from)
        .map(|root| root.join("Fonts"))
}

fn first_font_file(directory: Option<&Path>, names: &[&str]) -> Option<Vec<u8>> {
    let directory = directory?;
    names
        .iter()
        .map(|name| directory.join(name))
        .find_map(|path| std::fs::read(path).ok())
}

struct VariableFace {
    blob: Blob,
    has_weight: bool,
    opsz_range: Option<(f32, f32)>,
}

impl VariableFace {
    fn new(bytes: Vec<u8>) -> Self {
        let blob: Blob = Arc::new(bytes);
        let data = FontData::from_blob(blob.clone(), 0);
        let axes = data.variation_axes();
        let has_weight = axes.iter().any(|axis| {
            axis.name
                .as_deref()
                .is_some_and(|name| name.eq_ignore_ascii_case("weight"))
        });
        let opsz_range = axes.iter().find_map(|axis| {
            axis.name
                .as_deref()
                .filter(|name| name.eq_ignore_ascii_case("optical size"))
                .map(|_| (axis.range.min, axis.range.max))
        });
        Self {
            blob,
            has_weight,
            opsz_range,
        }
    }

    fn font(&self, size_tenths: u16, weight: u16, use_opsz: bool) -> FontData {
        if !self.has_weight && self.opsz_range.is_none() {
            return FontData::from_blob(self.blob.clone(), 0);
        }
        let mut coords: Vec<(&str, f32)> = Vec::new();
        if self.has_weight {
            coords.push(("wght", f32::from(weight)));
        }
        if let (true, Some((min, max))) = (use_opsz, self.opsz_range) {
            coords.push(("opsz", (f32::from(size_tenths) / 10.0).clamp(min, max)));
        }
        FontData::from_blob(self.blob.clone(), 0).tweak(FontTweak {
            coords: VariationCoords::new(coords),
            ..Default::default()
        })
    }
}

fn static_face(directory: Option<&Path>, names: &[&str]) -> Option<Blob> {
    first_font_file(directory, names).map(|bytes| Arc::new(bytes) as Blob)
}

struct FontSources {
    variable: Option<VariableFace>,
    regular: Option<Blob>,
    semibold: Option<Blob>,
    bold: Option<Blob>,
}

impl FontSources {
    fn load(
        env_name: &str,
        directory: Option<&Path>,
        variable_names: &[&str],
        static_files: [&[&str]; 3],
    ) -> Option<Self> {
        let variable = env_font(env_name)
            .or_else(|| first_font_file(directory, variable_names))
            .map(VariableFace::new);
        let [regular, semibold, bold] = static_files.map(|names| static_face(directory, names));
        if variable.is_none() && regular.is_none() && semibold.is_none() && bold.is_none() {
            return None;
        }
        Some(Self {
            variable,
            regular,
            semibold,
            bold,
        })
    }

    fn font(&self, size_tenths: u16, weight: u16, use_opsz: bool) -> Option<FontData> {
        if let Some(variable) = &self.variable
            && (variable.has_weight || variable.opsz_range.is_some())
        {
            return Some(variable.font(size_tenths, weight, use_opsz));
        }
        let blob = if weight >= 700 {
            self.bold.as_ref().or(self.semibold.as_ref())
        } else if weight >= 600 {
            self.semibold.as_ref().or(self.regular.as_ref())
        } else {
            self.regular.as_ref()
        }?
        .clone();
        Some(FontData::from_blob(blob, 0))
    }
}

fn add_family(definitions: &mut FontDefinitions, name: &str, data: FontData, fallback: &[String]) {
    definitions
        .font_data
        .insert(name.to_string(), Arc::new(data));
    let mut family = vec![name.to_string()];
    family.extend(fallback.iter().cloned());
    definitions
        .families
        .insert(FontFamily::Name(Arc::from(name)), family);
}

/// Register the ledger families. Call once, after the suite fonts are installed.
pub(crate) fn install(ctx: &egui::Context) {
    let directory = windows_font_dir();
    let sans = FontSources::load(
        "VNCODE_SANS_FONT",
        directory.as_deref(),
        &["SegUIVar.ttf"],
        [&["segoeui.ttf"], &["seguisb.ttf"], &["segoeuib.ttf"]],
    );
    let mono = FontSources::load(
        "VNCODE_MONO_FONT",
        directory.as_deref(),
        &["CascadiaMono.ttf", "CascadiaCode.ttf"],
        [&["consola.ttf"], &["consolab.ttf"], &["consolab.ttf"]],
    );
    if sans.is_none() && mono.is_none() {
        return;
    }

    let mut definitions = ctx.fonts(|fonts| fonts.definitions().clone());
    let sans_fallback = definitions
        .families
        .get(&FontFamily::Proportional)
        .cloned()
        .unwrap_or_default();
    let mono_fallback = definitions
        .families
        .get(&FontFamily::Monospace)
        .cloned()
        .unwrap_or_default();

    if let Some(sans) = &sans {
        for size in SANS_SIZES {
            for weight in SANS_WEIGHTS {
                if let Some(data) = sans.font(size, weight, true) {
                    let name = family_name("sans", size, weight);
                    add_family(&mut definitions, &name, data, &sans_fallback);
                }
            }
        }
        SANS_ACTIVE.store(true, Ordering::Relaxed);
    }
    if let Some(mono) = &mono {
        for size in MONO_SIZES {
            for weight in MONO_WEIGHTS {
                if let Some(data) = mono.font(size, weight, false) {
                    let name = family_name("mono", size, weight);
                    add_family(&mut definitions, &name, data, &mono_fallback);
                }
            }
        }
        MONO_ACTIVE.store(true, Ordering::Relaxed);
    }
    ctx.set_fonts(definitions);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn families_are_keyed_by_size_and_weight() {
        assert_ne!(family_name("sans", 120, 400), family_name("sans", 125, 400));
        assert_ne!(family_name("sans", 120, 400), family_name("sans", 120, 650));
        assert_eq!(lookup(&ids().sans, 12.5, 600).map(|id| id.size), Some(12.5));
        assert!(lookup(&ids().sans, 11.0, 400).is_none());
    }
}
