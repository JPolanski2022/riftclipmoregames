//! Ranked emblem images for the rank panel.

use eframe::egui::ColorImage;
use std::path::Path;

/// Height the emblems are kept at; they are drawn at about a third of this.
const HEIGHT: u32 = 72;

/// Load a ranked emblem PNG, cropped to its visible part (the client's images
/// are mostly empty space) and scaled down. `None` if it cannot be read.
pub fn load(path: &Path) -> Option<ColorImage> {
    let img = image::open(path).ok()?.to_rgba8();
    let (w, h) = img.dimensions();
    let (mut x0, mut y0, mut x1, mut y1) = (w, h, 0, 0);
    for (x, y, p) in img.enumerate_pixels() {
        if p[3] > 24 {
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
        }
    }
    if x1 < x0 || y1 < y0 {
        return None;
    }
    let cropped = image::imageops::crop_imm(&img, x0, y0, x1 - x0 + 1, y1 - y0 + 1).to_image();
    let (cw, ch) = cropped.dimensions();
    let height = HEIGHT.min(ch);
    let width = ((cw as f32) * height as f32 / ch as f32).round().max(1.0) as u32;
    let small = image::imageops::resize(&cropped, width, height, image::imageops::FilterType::Triangle);
    Some(ColorImage::from_rgba_unmultiplied([width as usize, height as usize], small.as_raw()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crops_to_the_visible_part() {
        let dir = std::env::temp_dir().join(format!("riftclip-emblem-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("e.png");
        // 400 x 200, transparent except a 100 x 50 block.
        let mut img = image::RgbaImage::new(400, 200);
        for y in 80..130 {
            for x in 150..250 {
                img.put_pixel(x, y, image::Rgba([200, 160, 60, 255]));
            }
        }
        img.save(&path).unwrap();
        let out = load(&path).unwrap();
        assert_eq!(out.size, [100, 50]);
        assert!(load(&dir.join("missing.png")).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
