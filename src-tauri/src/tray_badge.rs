/// Draw a task count badge on the tray icon.
pub fn render_tray_badge_icon(
    base_rgba: &[u8],
    w: u32,
    h: u32,
    running: usize,
    completed: usize,
) -> Vec<u8> {
    let mut buf = base_rgba.to_vec();
    if (running == 0 && completed == 0) || w < 16 || h < 16 {
        return buf;
    }

    // 优先展示已完成数（绿标提醒按快捷键弹出），其次展示运行中数（橙/红标）
    let (count, fill_rgb) = if completed > 0 {
        (completed, [16u8, 185u8, 129u8]) // emerald #10b981
    } else if running >= 5 {
        (running, [239u8, 68u8, 68u8]) // red #ef4444
    } else {
        (running, [249u8, 115u8, 22u8]) // orange #f97316
    };

    let radius = ((w.min(h) as f32) * 0.27).max(6.0);
    let cx = (w as f32) - radius - 1.0;
    let cy = (h as f32) - radius - 1.0;

    for py in 0..h {
        for px in 0..w {
            let dx = px as f32 + 0.5 - cx;
            let dy = py as f32 + 0.5 - cy;
            let dist = (dx * dx + dy * dy).sqrt();
            let idx = ((py * w + px) * 4) as usize;
            if dist <= radius + 1.2 {
                if dist <= radius - 0.6 {
                    buf[idx] = fill_rgb[0];
                    buf[idx + 1] = fill_rgb[1];
                    buf[idx + 2] = fill_rgb[2];
                    buf[idx + 3] = 255;
                } else {
                    // 白色描边增强任务栏深/浅色对比度
                    buf[idx] = 255;
                    buf[idx + 1] = 255;
                    buf[idx + 2] = 255;
                    buf[idx + 3] = 245;
                }
            }
        }
    }

    // 3x5 像素字模（1..9 与 '+' 表示 9+）
    let glyph: [u8; 5] = match count {
        1 => [0b010, 0b110, 0b010, 0b010, 0b111],
        2 => [0b111, 0b001, 0b111, 0b100, 0b111],
        3 => [0b111, 0b001, 0b111, 0b001, 0b111],
        4 => [0b101, 0b101, 0b111, 0b001, 0b001],
        5 => [0b111, 0b100, 0b111, 0b001, 0b111],
        6 => [0b111, 0b100, 0b111, 0b101, 0b111],
        7 => [0b111, 0b001, 0b001, 0b010, 0b010],
        8 => [0b111, 0b101, 0b111, 0b101, 0b111],
        9 => [0b111, 0b101, 0b111, 0b001, 0b111],
        _ => [0b000, 0b010, 0b111, 0b010, 0b000], // '+'
    };

    let cell = ((radius * 0.34).round() as i32).max(1);
    let gw = 3 * cell;
    let gh = 5 * cell;
    let start_x = (cx.round() as i32) - gw / 2;
    let start_y = (cy.round() as i32) - gh / 2;

    for (row, bits) in glyph.iter().enumerate() {
        for col in 0..3 {
            if (bits >> (2 - col)) & 1 == 1 {
                for dy in 0..cell {
                    for dx in 0..cell {
                        let px = start_x + (col as i32) * cell + dx;
                        let py = start_y + (row as i32) * cell + dy;
                        if px >= 0 && py >= 0 && (px as u32) < w && (py as u32) < h {
                            let idx = (((py as u32) * w + (px as u32)) * 4) as usize;
                            buf[idx] = 255;
                            buf[idx + 1] = 255;
                            buf[idx + 2] = 255;
                            buf[idx + 3] = 255;
                        }
                    }
                }
            }
        }
    }

    buf
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tray_badge_renders_without_panicking() {
        let base = vec![0u8; 32 * 32 * 4];
        let idle = render_tray_badge_icon(&base, 32, 32, 0, 0);
        assert_eq!(idle, base);

        let active = render_tray_badge_icon(&base, 32, 32, 3, 1);
        assert_ne!(active, base);
        assert_eq!(active.len(), base.len());
    }
}
