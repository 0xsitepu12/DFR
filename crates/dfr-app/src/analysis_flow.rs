use egui::{Color32, RichText, Stroke};

use crate::theme;

pub fn show(ui: &mut egui::Ui) {
    theme::card().show(ui, |ui| {
        ui.vertical(|ui| {
            ui.horizontal(|ui| {
                ui.label(RichText::new("Alur Analisis Gangguan").strong().size(18.0));
                ui.label(
                    RichText::new("REFERENSI")
                        .small()
                        .strong()
                        .color(theme::ACCENT_BLUE),
                );
            });
            ui.label(
                RichText::new("Panduan pemeriksaan DFR + LDS; belum menjadi keputusan otomatis.")
                    .small()
                    .color(theme::MUTED_FOREGROUND),
            );
            ui.add_space(theme::SPACE_MD);

            ui.horizontal_wrapped(|ui| {
                flow_node(ui, "MULAI", "Gangguan", 112.0, theme::ACCENT_BLUE);
                connector(ui, "→");
                flow_node(ui, "DATA", "Unduh DFR + LDS", 160.0, theme::ACCENT_BLUE);
                connector(ui, "→");
                flow_node(
                    ui,
                    "CEK 01",
                    "Ada perubahan arus dan tegangan?",
                    208.0,
                    theme::STATUS_WARNING,
                );
                route_badge(ui, "TIDAK → NSF", theme::MUTED_FOREGROUND);
            });

            ui.add_space(theme::SPACE_SM);
            ui.horizontal_wrapped(|ui| {
                route_badge(ui, "YA ↓", theme::STATUS_OK);
                flow_node(
                    ui,
                    "CEK 02",
                    "Aktivitas petir + IN + ripple tiga fasa?",
                    224.0,
                    theme::STATUS_WARNING,
                );
                route_badge(ui, "YA → PETIR", theme::STATUS_OK);
                route_badge(ui, "TIDAK →", theme::MUTED_FOREGROUND);
                flow_node(ui, "CEK 03", "Terdapat IN?", 140.0, theme::STATUS_WARNING);
            });

            ui.add_space(theme::SPACE_MD);
            ui.columns(2, |columns| {
                branch_panel(
                    &mut columns[0],
                    "TIDAK ADA IN",
                    "Tinjau kondisi arus pra-gangguan",
                    theme::MUTED_FOREGROUND,
                    |ui| {
                        flow_node(
                            ui,
                            "CEK 04",
                            "Pembebanan pra-gangguan ≥80%?",
                            224.0,
                            theme::STATUS_WARNING,
                        );
                        ui.add_space(theme::SPACE_SM);
                        ui.horizontal_wrapped(|ui| {
                            route_badge(ui, "TIDAK → FLYING OBJECT", theme::ACCENT_BLUE);
                            route_badge(ui, "YA → SAGGING KONDUKTOR", theme::ACCENT_BLUE);
                        });
                    },
                );
                branch_panel(
                    &mut columns[1],
                    "YA, IN TERDETEKSI",
                    "Periksa jalur arus tanah dan bentuk gelombang",
                    theme::ACCENT_BLUE,
                    |ui| {
                        flow_node(
                            ui,
                            "CEK 05",
                            "IN naik ≥120 ms dan arus tanah 0,6–0,9 pu?",
                            256.0,
                            theme::STATUS_WARNING,
                        );
                        ui.horizontal_wrapped(|ui| {
                            route_badge(ui, "YA → POHON", theme::ACCENT_BLUE);
                            route_badge(ui, "TIDAK ↓", theme::MUTED_FOREGROUND);
                        });
                        flow_node(
                            ui,
                            "CEK 06",
                            "Unbalance arus dan arus fasa terganggu turun ke nol?",
                            256.0,
                            theme::STATUS_WARNING,
                        );
                        ui.horizontal_wrapped(|ui| {
                            route_badge(ui, "YA → KONDUKTOR PUTUS", theme::ACCENT_BLUE);
                            route_badge(ui, "TIDAK ↓", theme::MUTED_FOREGROUND);
                        });
                        flow_node(
                            ui,
                            "CEK 07",
                            "Harmonik ke-2/4/6 ≥3% dan THD >20%?",
                            256.0,
                            theme::STATUS_WARNING,
                        );
                        ui.horizontal_wrapped(|ui| {
                            route_badge(ui, "TIDAK → USF", theme::ACCENT_BLUE);
                            route_badge(ui, "YA → HEWAN", theme::ACCENT_BLUE);
                        });
                    },
                );
            });
        });
    });
}

fn flow_node(ui: &mut egui::Ui, label: &str, text: &str, width: f32, accent: Color32) {
    egui::Frame::none()
        .fill(accent.linear_multiply(0.1))
        .stroke(Stroke::new(1.0_f32, accent.linear_multiply(0.62)))
        .rounding(egui::Rounding::same(theme::CARD_ROUNDING))
        .inner_margin(theme::SPACE_SM)
        .show(ui, |ui| {
            ui.set_min_width(width);
            ui.set_max_width(width);
            ui.label(RichText::new(label).small().strong().color(accent));
            ui.label(RichText::new(text).color(theme::FOREGROUND));
        });
}

fn connector(ui: &mut egui::Ui, text: &str) {
    ui.label(
        RichText::new(text)
            .strong()
            .size(20.0)
            .color(theme::MUTED_FOREGROUND),
    );
}

fn route_badge(ui: &mut egui::Ui, text: &str, color: Color32) {
    egui::Frame::none()
        .fill(color.linear_multiply(0.1))
        .stroke(Stroke::new(1.0_f32, color.linear_multiply(0.4)))
        .rounding(egui::Rounding::same(theme::CARD_ROUNDING))
        .inner_margin(egui::vec2(theme::SPACE_SM, theme::SPACE_XS))
        .show(ui, |ui| {
            ui.label(RichText::new(text).small().strong().color(color));
        });
}

fn branch_panel(
    ui: &mut egui::Ui,
    title: &str,
    description: &str,
    accent: Color32,
    add_contents: impl FnOnce(&mut egui::Ui),
) {
    egui::Frame::none()
        .fill(theme::PANEL)
        .stroke(Stroke::new(1.0_f32, accent.linear_multiply(0.36)))
        .rounding(egui::Rounding::same(theme::CARD_ROUNDING))
        .inner_margin(theme::SPACE_MD)
        .show(ui, |ui| {
            ui.label(RichText::new(title).strong().color(accent));
            ui.label(
                RichText::new(description)
                    .small()
                    .color(theme::MUTED_FOREGROUND),
            );
            ui.add_space(theme::SPACE_SM);
            add_contents(ui);
        });
}
