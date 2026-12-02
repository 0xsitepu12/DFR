use dfr_core::analysis::classify::{classify, FaultType, PhaseCurrents};
use dfr_core::analysis::locate::{locate, FaultLoopInputs};
use dfr_core::model::AnalogChannel;
use dfr_core::Recording;
use egui::RichText;
use egui_plot::{HLine, Line, LineStyle, Plot, PlotPoints, VLine};

use crate::clock;
use crate::feeder::{detect_feeders, Feeder};
use crate::line_params::LineParamsInput;
use crate::theme;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActiveTab {
    Grafik,
    Analisis,
}

pub struct DfrApp {
    record: Option<Recording>,
    feeders: Vec<Feeder>,
    selected_feeder: usize,
    line_params: LineParamsInput,
    analysis_sample: usize,
    excitation_ratio: f64,
    ground_ratio: f64,
    error_message: Option<String>,
    active_tab: ActiveTab,
    /// Set for exactly one frame after the user clicks "Reset Tampilan
    /// Grafik", so every waveform plot is told to reset its pan/zoom back
    /// to the default view; cleared once that frame has been drawn so the
    /// user can freely pan/zoom again afterwards.
    request_plot_reset: bool,
}

impl Default for DfrApp {
    fn default() -> Self {
        Self {
            record: None,
            feeders: Vec::new(),
            selected_feeder: 0,
            line_params: LineParamsInput::default(),
            analysis_sample: 0,
            excitation_ratio: 1.5,
            ground_ratio: 0.3,
            error_message: None,
            active_tab: ActiveTab::Grafik,
            request_plot_reset: false,
        }
    }
}

impl DfrApp {
    fn open_file_dialog(&mut self) {
        let Some(path) = rfd::FileDialog::new()
            .add_filter("DFR record", &["zip", "cdf"])
            .pick_file()
        else {
            return;
        };
        match std::fs::read(&path).map(|bytes| dfr_core::load_record(&bytes)) {
            Ok(Ok(record)) => {
                self.feeders = detect_feeders(&record);
                self.selected_feeder = 0;
                self.analysis_sample = record.trigger_sample_index;
                self.record = Some(record);
                self.error_message = None;
                self.request_plot_reset = true;
            }
            Ok(Err(e)) => self.error_message = Some(format!("Gagal membaca format DFR: {e}")),
            Err(e) => self.error_message = Some(format!("Gagal membaca file: {e}")),
        }
    }

    fn current_feeder(&self) -> Option<&Feeder> {
        self.feeders.get(self.selected_feeder)
    }
}

impl eframe::App for DfrApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        egui::TopBottomPanel::top("top_bar")
            .frame(egui::Frame::none().fill(theme::PANEL).inner_margin(egui::Margin::symmetric(
                theme::SPACE_LG,
                theme::SPACE_MD,
            )))
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("DFR Analisis").strong().size(16.0));
                    ui.add_space(theme::SPACE_MD);
                    if ui.button("Buka File DFR...").clicked() {
                        self.open_file_dialog();
                    }
                    if let Some(record) = &self.record {
                        ui.separator();
                        ui.label(
                            RichText::new(format!(
                                "{}  \u{2022}  {}",
                                record.station_name, record.device_name
                            ))
                            .color(theme::FOREGROUND),
                        );
                        ui.label(
                            RichText::new(format!(
                                "{:.2} s @ {:.0} Hz ({} sampel)",
                                record.duration_seconds(),
                                record.sample_rate_hz,
                                record.sample_count
                            ))
                            .monospace()
                            .color(theme::MUTED_FOREGROUND),
                        );
                    }
                });
                if let Some(err) = &self.error_message {
                    ui.horizontal(|ui| {
                        theme::status_dot(ui, theme::STATUS_DANGER);
                        ui.colored_label(theme::STATUS_DANGER, err);
                    });
                }
            });

        // Taken out for the duration of this frame so the panels below can
        // hold `&Recording` alongside `&mut self` without a double borrow;
        // put back before returning. Avoids cloning the sample data every
        // frame, which matters since a record can hold tens of megabytes.
        let Some(record) = self.record.take() else {
            egui::CentralPanel::default().show(ctx, |ui| {
                ui.centered_and_justified(|ui| {
                    ui.label(
                        RichText::new("Buka file DFR (.zip/.cdf) untuk mulai analisis.")
                            .color(theme::MUTED_FOREGROUND)
                            .size(16.0),
                    );
                });
            });
            return;
        };

        egui::TopBottomPanel::top("tab_bar")
            .frame(egui::Frame::none().fill(theme::PANEL).inner_margin(egui::Margin::symmetric(
                theme::SPACE_LG,
                theme::SPACE_SM,
            )))
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    tab_button(ui, &mut self.active_tab, ActiveTab::Grafik, "Grafik");
                    tab_button(ui, &mut self.active_tab, ActiveTab::Analisis, "Analisis");
                });
            });

        // Only one of the two tabs is a `CentralPanel` per frame: splitting
        // the waveform away from the controls/results into its own tab is
        // what lets the plots use the full window width instead of sharing
        // it with a permanent side panel.
        match self.active_tab {
            ActiveTab::Grafik => {
                egui::CentralPanel::default()
                    .frame(egui::Frame::none().fill(theme::BACKGROUND).inner_margin(theme::SPACE_LG))
                    .show(ctx, |ui| self.waveform_panel(ui, &record));
            }
            ActiveTab::Analisis => {
                egui::CentralPanel::default()
                    .frame(egui::Frame::none().fill(theme::BACKGROUND).inner_margin(theme::SPACE_LG))
                    .show(ctx, |ui| self.controls_panel(ui, &record));
            }
        }

        self.record = Some(record);
    }
}

impl DfrApp {
    /// Laid out as a bento grid rather than one long vertical stack: small
    /// setting cards share a row across the full window width, the sample
    /// slider gets its own full-width row (it benefits from the space),
    /// and the two result cards are large and side by side since they are
    /// what the engineer actually came here to read.
    fn controls_panel(&mut self, ui: &mut egui::Ui, record: &Recording) {
        egui::ScrollArea::vertical().show(ui, |ui| {
            ui.columns(3, |columns| {
                section_card(&mut columns[0], "Feeder", |ui| {
                    if self.feeders.is_empty() {
                        ui.label(
                            RichText::new("Tidak ada feeder yang terdeteksi dari nama channel.")
                                .color(theme::MUTED_FOREGROUND),
                        );
                        return;
                    }
                    let previous_feeder = self.selected_feeder;
                    egui::ComboBox::from_id_salt("feeder_select")
                        .width(ui.available_width())
                        .selected_text(
                            self.current_feeder()
                                .map(|f| f.name.clone())
                                .unwrap_or_default(),
                        )
                        .show_ui(ui, |ui| {
                            for (i, feeder) in self.feeders.iter().enumerate() {
                                ui.selectable_value(&mut self.selected_feeder, i, &feeder.name);
                            }
                        });
                    if self.selected_feeder != previous_feeder {
                        // Otherwise the waveform plots would keep the
                        // previous feeder's pan/zoom and y-scale, which
                        // reads as broken since the new data rarely shares
                        // the old one's range.
                        self.request_plot_reset = true;
                    }
                });

                section_card(&mut columns[1], "Parameter Saluran", |ui| {
                    ui.add(
                        egui::Slider::new(&mut self.line_params.length_km, 1.0..=400.0)
                            .text("Panjang (km)"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.line_params.x1_ohm_per_km, 0.1..=1.0)
                            .text("X1 (ohm/km)"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.line_params.nominal_current_amps, 10.0..=3000.0)
                            .text("Arus nominal (A)"),
                    );
                });

                section_card(&mut columns[2], "Ambang Klasifikasi", |ui| {
                    ui.add(
                        egui::Slider::new(&mut self.excitation_ratio, 1.1..=5.0)
                            .text("Rasio arus fasa"),
                    );
                    ui.add(
                        egui::Slider::new(&mut self.ground_ratio, 0.05..=2.0)
                            .text("Rasio arus tanah"),
                    );
                });
            });

            ui.add_space(theme::SPACE_MD);
            section_card(ui, "Titik Analisis", |ui| {
                ui.add(
                    egui::Slider::new(
                        &mut self.analysis_sample,
                        0..=record.sample_count.saturating_sub(1),
                    )
                    .text("Indeks sampel"),
                );
                ui.horizontal(|ui| {
                    ui.label(
                        RichText::new(format!(
                            "t = {:.4} s  (trigger @ {:.4} s)",
                            self.analysis_sample as f64 / record.sample_rate_hz,
                            record.trigger_sample_index as f64 / record.sample_rate_hz
                        ))
                        .monospace()
                        .color(theme::MUTED_FOREGROUND),
                    );
                    ui.add_space(theme::SPACE_MD);
                    ui.label(
                        RichText::new(clock::format_datetime(
                            record.epoch_seconds_local_at(self.analysis_sample),
                        ))
                        .monospace()
                        .color(theme::FOREGROUND),
                    );
                    if ui.button("Lompat ke titik trigger").clicked() {
                        self.analysis_sample = record.trigger_sample_index;
                    }
                });
            });

            ui.add_space(theme::SPACE_MD);
            ui.columns(2, |columns| {
                self.classification_card(&mut columns[0], record);
                self.location_card(&mut columns[1], record);
            });
        });
    }

    fn classification_card(&self, ui: &mut egui::Ui, record: &Recording) {
        let Some(feeder) = self.current_feeder() else {
            return;
        };
        let channel = |name: &str| -> &[f32] {
            record
                .analog(name)
                .map(|c: &AnalogChannel| c.samples.as_slice())
                .unwrap_or(&[])
        };

        let currents = PhaseCurrents {
            ir: channel(&feeder.ir),
            is: channel(&feeder.is),
            it: channel(&feeder.it),
            ground: channel(&feeder.ground),
        };
        let fault_type = classify(
            &currents,
            record.sample_rate_hz,
            record.line_frequency_hz,
            self.analysis_sample,
            self.line_params.nominal_current_amps,
            self.excitation_ratio,
            self.ground_ratio,
        );

        let (status_color, severity_label) = fault_severity(&fault_type);
        theme::status_card(status_color).show(ui, |ui| {
            ui.horizontal(|ui| {
                theme::status_dot(ui, status_color);
                ui.label(RichText::new("Klasifikasi Gangguan").strong());
            });
            ui.add_space(theme::SPACE_XS);
            ui.label(RichText::new(format!("{fault_type}")).size(16.0).strong());
            ui.label(RichText::new(severity_label).color(theme::MUTED_FOREGROUND));
        });
    }

    fn location_card(&self, ui: &mut egui::Ui, record: &Recording) {
        let Some(feeder) = self.current_feeder() else {
            return;
        };
        let channel = |name: &str| -> &[f32] {
            record
                .analog(name)
                .map(|c: &AnalogChannel| c.samples.as_slice())
                .unwrap_or(&[])
        };

        let currents = PhaseCurrents {
            ir: channel(&feeder.ir),
            is: channel(&feeder.is),
            it: channel(&feeder.it),
            ground: channel(&feeder.ground),
        };
        let fault_type = classify(
            &currents,
            record.sample_rate_hz,
            record.line_frequency_hz,
            self.analysis_sample,
            self.line_params.nominal_current_amps,
            self.excitation_ratio,
            self.ground_ratio,
        );

        let loop_inputs = FaultLoopInputs {
            vr: channel(&feeder.vr),
            vs: channel(&feeder.vs),
            vt: channel(&feeder.vt),
            ir: channel(&feeder.ir),
            is: channel(&feeder.is),
            it: channel(&feeder.it),
        };
        let locate_result = locate(
            &fault_type,
            &loop_inputs,
            record.sample_rate_hz,
            record.line_frequency_hz,
            self.analysis_sample,
            &self.line_params.as_line_parameters(),
        );
        let location_color = match &locate_result {
            Ok(r) if r.outside_line => theme::STATUS_WARNING,
            Ok(_) => theme::STATUS_OK,
            Err(_) => theme::MUTED_FOREGROUND,
        };
        theme::status_card(location_color).show(ui, |ui| {
            ui.horizontal(|ui| {
                theme::status_dot(ui, location_color);
                ui.label(RichText::new("Lokasi Gangguan (estimasi)").strong());
            });
            ui.add_space(theme::SPACE_XS);
            match &locate_result {
                Ok(result) => {
                    ui.label(
                        RichText::new(format!("{:.2} km", result.distance_km))
                            .monospace()
                            .size(20.0)
                            .strong(),
                    );
                    ui.label(
                        RichText::new(format!(
                            "{:.1}% dari panjang saluran",
                            result.percent_of_line
                        ))
                        .monospace()
                        .color(theme::MUTED_FOREGROUND),
                    );
                    if result.outside_line {
                        ui.add_space(theme::SPACE_XS);
                        ui.label(RichText::new(
                            "Di luar rentang saluran \u{2014} periksa parameter atau titik analisis.",
                        )
                        .color(theme::STATUS_WARNING));
                    }
                }
                Err(e) => {
                    ui.label(RichText::new(format!("Tidak dapat dihitung: {e}")).color(theme::MUTED_FOREGROUND));
                }
            }
            ui.add_space(theme::SPACE_XS);
            ui.label(
                RichText::new(
                    "Metode reaktansi satu-sisi, tanpa kompensasi urutan-nol. \
                     Perkiraan awal, bukan angka final.",
                )
                .small()
                .color(theme::MUTED_FOREGROUND),
            );
        });
    }

    fn waveform_panel(&mut self, ui: &mut egui::Ui, record: &Recording) {
        // Cloned (a handful of small Strings) so the borrow of `self.feeders`
        // doesn't overlap with the `&mut self.request_plot_reset` access the
        // reset button below needs.
        let Some(feeder) = self.current_feeder().cloned() else {
            ui.label(RichText::new("Pilih feeder di tab Analisis.").color(theme::MUTED_FOREGROUND));
            return;
        };
        // Folded into every plot id below: a second safety net against
        // showing one feeder's data under another's stale pan/zoom/scale,
        // on top of the explicit reset the combo box already triggers when
        // the selection changes.
        let feeder_index = self.selected_feeder;
        // Plotted in milliseconds rather than seconds: most DFR records last
        // well under a second, so a seconds axis only ever shows "0" and
        // "1" — milliseconds gives egui_plot enough range to lay out
        // meaningful tick marks.
        let dt_ms = 1000.0 / record.sample_rate_hz;
        let analysis_time_ms = self.analysis_sample as f64 * dt_ms;
        let start_epoch = record.start_epoch_seconds_local;

        let to_points = |channel_name: &str| -> PlotPoints {
            let Some(channel) = record.analog(channel_name) else {
                return PlotPoints::new(vec![]);
            };
            decimated_points(&channel.samples, dt_ms)
        };
        // Turns a tick's ms-offset-from-start into the station's actual
        // wall-clock time, so the axis reads like a real event log instead
        // of an abstract "ms since record start".
        let axis_time_formatter = move |mark: egui_plot::GridMark, _range: &std::ops::RangeInclusive<f64>| {
            clock::format_time_of_day(start_epoch + mark.value / 1000.0)
        };

        ui.horizontal(|ui| {
            ui.label(RichText::new(&feeder.name).strong().size(18.0));
            if ui.button("\u{27F2} Reset Tampilan Grafik").clicked() {
                self.request_plot_reset = true;
            }
        });
        ui.horizontal(|ui| {
            ui.label(
                RichText::new(format!("Mulai rekam: {}", clock::format_datetime(start_epoch)))
                    .small()
                    .color(theme::MUTED_FOREGROUND),
            );
            ui.add_space(theme::SPACE_MD);
            ui.label(
                RichText::new(format!(
                    "Trigger: {}",
                    clock::format_datetime(record.epoch_seconds_local_at(record.trigger_sample_index))
                ))
                .small()
                .color(theme::STATUS_WARNING),
            );
        });
        ui.add_space(theme::SPACE_SM);

        // All channels share one time axis and one cursor, like a
        // multi-trace recorder view: panning/zooming or hovering any one
        // row moves every other row together, instead of each channel
        // having its own independent plot to wrangle.
        const PLOT_HEIGHT: f32 = 110.0;
        const TIME_SYNC_GROUP: &str = "dfr_waveform_time_sync";
        let do_reset = self.request_plot_reset;

        // `time_axis` is only `Some` for the very first row (ticks pinned
        // to the very top of the stack) and the very last row (ticks at
        // the very bottom) — one shared ruler for the whole block instead
        // of every row repeating its own.
        // No background/border per row and no label line above the plot —
        // the channel name is instead painted directly onto the trace's
        // own top-right corner after it's drawn (clear of the y-axis
        // numbers on the left), and row spacing is zeroed out below, so
        // the whole stack reads as one continuous strip (like a paper/log
        // recorder) instead of a column of boxed charts.
        let plot_row = |ui: &mut egui::Ui,
                         id: &str,
                         label: &str,
                         channel_name: &str,
                         color: egui::Color32,
                         time_axis: Option<egui_plot::VPlacement>| {
            let mut plot = Plot::new(format!("{id}_{feeder_index}"))
                .height(PLOT_HEIGHT)
                .show_background(true)
                .show_axes([time_axis.is_some(), true])
                .link_axis(TIME_SYNC_GROUP, true, false)
                .link_cursor(TIME_SYNC_GROUP, true, false);
            if let Some(placement) = time_axis {
                plot = plot
                    .x_axis_label("Waktu")
                    .x_axis_formatter(axis_time_formatter)
                    .x_axis_position(placement);
            }
            if do_reset {
                plot = plot.reset();
            }
            let bounds = record.analog(channel_name).map(|c| (c.min_value, c.max_value));
            let response = plot.show(ui, |plot_ui| {
                plot_ui.line(Line::new(to_points(channel_name)).color(color).width(1.3_f32));
                plot_ui.vline(VLine::new(analysis_time_ms).color(theme::CHART_CURSOR).width(1.5_f32));
                // Dotted reference lines at the channel's device-calibrated
                // full-scale range, not a data-derived min/max, so it stays
                // put even as the user zooms into a slice of the trace.
                if let Some((min, max)) = bounds {
                    let style = LineStyle::dotted_loose();
                    plot_ui.hline(
                        HLine::new(min as f64).color(theme::CHART_LIMIT_LINE).style(style),
                    );
                    plot_ui.hline(
                        HLine::new(max as f64).color(theme::CHART_LIMIT_LINE).style(style),
                    );
                }
            });
            ui.painter().text(
                response.response.rect.right_top() + egui::vec2(-6.0, 2.0),
                egui::Align2::RIGHT_TOP,
                label,
                egui::FontId::monospace(11.0),
                color,
            );
        };

        // Every channel in one single, unbroken card — grouped by type
        // (all voltages, then all currents, then ground) and ordered
        // R / S / T within each group, flush against each other with no
        // gaps, so it reads as one wrapped block rather than separate
        // pieces.
        egui::ScrollArea::vertical().show(ui, |ui| {
            theme::card().show(ui, |ui| {
                theme::chart_visuals(ui, |ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    plot_row(
                        ui, "vr_plot", "VR (V)", &feeder.vr, theme::PHASE_R,
                        Some(egui_plot::VPlacement::Top),
                    );
                    plot_row(ui, "vs_plot", "VS (V)", &feeder.vs, theme::PHASE_S, None);
                    plot_row(ui, "vt_plot", "VT (V)", &feeder.vt, theme::PHASE_T, None);
                    plot_row(ui, "ir_plot", "IR (A)", &feeder.ir, theme::PHASE_R, None);
                    plot_row(ui, "is_plot", "IS (A)", &feeder.is, theme::PHASE_S, None);
                    plot_row(ui, "it_plot", "IT (A)", &feeder.it, theme::PHASE_T, None);
                    plot_row(
                        ui,
                        "in_plot",
                        "IN \u{2014} arus tanah (A)",
                        &feeder.ground,
                        theme::GROUND,
                        None,
                    );
                });
            });
        });

        if do_reset {
            self.request_plot_reset = false;
        }
    }
}

/// Maps a classification result to a semantic status color and a plain-text
/// severity label, so the color is never the only signal (text is always
/// shown alongside it).
fn fault_severity(fault_type: &FaultType) -> (egui::Color32, &'static str) {
    match fault_type {
        FaultType::None => (theme::STATUS_OK, "Normal \u{2014} tidak ada indikasi gangguan"),
        FaultType::SinglePhaseToGround(_) => {
            (theme::STATUS_WARNING, "Gangguan terdeteksi \u{2014} 1 fasa ke tanah")
        }
        FaultType::PhaseToPhase(_, _) => {
            (theme::STATUS_WARNING, "Gangguan terdeteksi \u{2014} antar fasa")
        }
        FaultType::DoublePhaseToGround(_, _) => {
            (theme::STATUS_DANGER, "Gangguan berat \u{2014} 2 fasa ke tanah")
        }
        FaultType::ThreePhase | FaultType::ThreePhaseToGround => {
            (theme::STATUS_DANGER, "Gangguan berat \u{2014} 3 fasa")
        }
    }
}

/// One tab-bar button: a plain toggle rendered as underlined text when
/// active, so switching between the full-width graph and the analysis
/// controls is a single click.
fn tab_button(ui: &mut egui::Ui, active: &mut ActiveTab, tab: ActiveTab, label: &str) {
    let is_active = *active == tab;
    let text = if is_active {
        RichText::new(label).strong().color(theme::FOREGROUND).underline()
    } else {
        RichText::new(label).color(theme::MUTED_FOREGROUND)
    };
    if ui.add(egui::Button::new(text).frame(false)).clicked() {
        *active = tab;
    }
    ui.add_space(theme::SPACE_MD);
}

/// A titled card wrapping a group of related controls, so the analysis tab
/// reads as distinct sections instead of one long stack of widgets.
fn section_card(ui: &mut egui::Ui, title: &str, add_contents: impl FnOnce(&mut egui::Ui)) {
    theme::card().show(ui, |ui| {
        ui.label(RichText::new(title).strong().color(theme::FOREGROUND));
        ui.add_space(theme::SPACE_XS);
        add_contents(ui);
    });
}

/// Caps the number of points handed to the plotting widget so large
/// recordings stay smooth to pan/zoom, without touching the full-precision
/// data used for classification and fault location.
fn decimated_points(samples: &[f32], dt: f64) -> PlotPoints {
    const MAX_POINTS: usize = 6000;
    let stride = (samples.len() / MAX_POINTS).max(1);
    PlotPoints::from_iter(
        samples
            .iter()
            .enumerate()
            .step_by(stride)
            .map(move |(i, &v)| [i as f64 * dt, v as f64]),
    )
}
