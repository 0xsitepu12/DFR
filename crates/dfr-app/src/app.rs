use dfr_core::analysis::classify::{classify, FaultType, PhaseCurrents};
use dfr_core::analysis::locate::{locate, FaultLoopInputs, LocateError};
use dfr_core::model::AnalogChannel;
use dfr_core::Recording;
use egui::RichText;
use egui_plot::{HLine, Line, LineStyle, Plot, PlotBounds, PlotPoints, VLine};

use crate::clock;
use crate::feeder::{detect_feeders, incomplete_feeders, Feeder};
use crate::line_params::LineParamsInput;
use crate::theme;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ActiveTab {
    Grafik,
    Analisis,
}

#[derive(Clone, Copy)]
enum UiIcon {
    Feeder,
    Parameters,
    Thresholds,
    Analysis,
    Classification,
    Location,
    Info,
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
    waveform_x_bounds: Option<[f64; 2]>,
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
            waveform_x_bounds: None,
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
                self.waveform_x_bounds = None;
                self.request_plot_reset = true;
                self.record = Some(record);
                self.error_message = None;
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
            let content_width = ui.available_width();
            if ui.available_width() < 900.0 {
                self.feeder_section(ui, record);
                ui.add_space(theme::SPACE_SM);
                self.line_params_section(ui);
                ui.add_space(theme::SPACE_SM);
                self.classification_thresholds_section(ui);
            } else {
                ui.columns(3, |columns| {
                    self.feeder_section(&mut columns[0], record);
                    self.line_params_section(&mut columns[1]);
                    self.classification_thresholds_section(&mut columns[2]);
                });
            }

            ui.set_width(content_width);
            ui.add_space(theme::SPACE_MD);
            section_card(
                ui,
                "Titik Analisis",
                UiIcon::Analysis,
                theme::ACCENT_BLUE,
                |ui| {
                    ui.horizontal(|ui| {
                        ui.label("Indeks sampel");
                        let slider_width = (ui.available_width() - 112.0).max(80.0);
                        ui.add_sized(
                            egui::vec2(slider_width, ui.spacing().interact_size.y),
                            egui::Slider::new(
                                &mut self.analysis_sample,
                                0..=record.sample_count.saturating_sub(1),
                            )
                            .show_value(false),
                        );
                        ui.add(
                            egui::DragValue::new(&mut self.analysis_sample)
                                .range(0..=record.sample_count.saturating_sub(1)),
                        );
                    });
                    ui.label(
                        RichText::new(
                            "Magnitudo dihitung pada jendela satu siklus yang berakhir di sampel ini.",
                        )
                        .small()
                        .color(theme::MUTED_FOREGROUND),
                    );
                    ui.horizontal_wrapped(|ui| {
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
                },
            );

            ui.add_space(theme::SPACE_MD);
            if self.current_feeder().is_none() {
                section_card(
                    ui,
                    "Hasil analisis",
                    UiIcon::Info,
                    theme::ACCENT_BLUE,
                    |ui| {
                        ui.label(
                            RichText::new(
                                "Hasil belum tersedia. Pastikan rekaman memiliki channel VR/VS/VT, \
                                 IR/IS/IT, dan IN dengan nama feeder yang konsisten.",
                            )
                            .color(theme::MUTED_FOREGROUND),
                        );
                    },
                );
            } else if ui.available_width() < 760.0 {
                self.classification_card(ui, record);
                ui.add_space(theme::SPACE_SM);
                self.location_card(ui, record);
            } else {
                ui.columns(2, |columns| {
                    self.classification_card(&mut columns[0], record);
                    self.location_card(&mut columns[1], record);
                });
            }
        });
    }

    fn feeder_section(&mut self, ui: &mut egui::Ui, record: &Recording) {
        settings_section_card(ui, "Feeder", UiIcon::Feeder, theme::ACCENT_BLUE, |ui| {
            if self.feeders.is_empty() {
                let incomplete = incomplete_feeders(record);
                if incomplete.is_empty() {
                    ui.label(
                        RichText::new(
                            "Feeder tidak terdeteksi. Gunakan channel VR, VS, VT, IR, IS, IT, \
                             dan IN dengan nama feeder yang sama.",
                        )
                        .color(theme::MUTED_FOREGROUND),
                    );
                } else {
                    ui.label(
                        RichText::new("Feeder belum lengkap; channel yang kurang:")
                            .color(theme::MUTED_FOREGROUND),
                    );
                    for (name, missing) in incomplete {
                        ui.label(format!("{name}: {}", missing.join(", ")));
                    }
                }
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
                self.request_plot_reset = true;
            }
        });
    }

    fn line_params_section(&mut self, ui: &mut egui::Ui) {
        settings_section_card(
            ui,
            "Parameter Saluran",
            UiIcon::Parameters,
            theme::ACCENT_BLUE,
            |ui| {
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
                ui.label(
                    RichText::new(
                        "Nilai awal contoh, bukan dari rekaman. Cocokkan dengan data feeder; \
                         arus nominal menjadi dasar klasifikasi.",
                    )
                    .small()
                    .color(theme::MUTED_FOREGROUND),
                );
            },
        );
    }

    fn classification_thresholds_section(&mut self, ui: &mut egui::Ui) {
        let phase_threshold = self.line_params.nominal_current_amps * self.excitation_ratio;
        let ground_threshold = self.line_params.nominal_current_amps * self.ground_ratio;
        settings_section_card(
            ui,
            "Ambang Klasifikasi",
            UiIcon::Thresholds,
            theme::ACCENT_BLUE,
            |ui| {
                ui.label(
                    RichText::new(
                        "Magnitudo satu siklus dibandingkan dengan arus nominal × rasio.",
                    )
                    .small()
                    .color(theme::MUTED_FOREGROUND),
                );
                ui.add(
                    egui::Slider::new(&mut self.excitation_ratio, 1.1..=5.0)
                        .text("Rasio arus fasa"),
                )
                .on_hover_text("Ambang fasa = arus nominal × rasio fasa.");
                ui.add(
                    egui::Slider::new(&mut self.ground_ratio, 0.05..=2.0).text("Rasio arus tanah"),
                )
                .on_hover_text("Ambang tanah = arus nominal × rasio tanah.");
                ui.label(
                    RichText::new(format!(
                        "Ambang: fasa {phase_threshold:.0} A · tanah {ground_threshold:.0} A"
                    ))
                    .small()
                    .monospace()
                    .color(theme::MUTED_FOREGROUND),
                );
            },
        );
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
        status_result_card(ui, status_color, UiIcon::Classification, |ui| {
            ui.horizontal(|ui| {
                theme::status_dot(ui, status_color);
                ui.label(RichText::new("Klasifikasi Gangguan").strong());
            });
            ui.add_space(theme::SPACE_XS);
            ui.label(RichText::new(format!("{fault_type}")).size(28.0).strong());
            ui.label(RichText::new(severity_label).color(theme::MUTED_FOREGROUND));
            ui.add_space(theme::SPACE_SM);
            ui.separator();
            ui.horizontal(|ui| {
                ui_icon(ui, UiIcon::Info, theme::MUTED_FOREGROUND, 18.0);
                ui.label(
                    RichText::new("Indikasi berbasis ambang arus; bukan keputusan proteksi.")
                        .small()
                        .color(theme::MUTED_FOREGROUND),
                );
            });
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
        status_result_card(ui, theme::ACCENT_BLUE, UiIcon::Location, |ui| {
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
                            .size(32.0)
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
                    let message = match e {
                        LocateError::NoFault => {
                            "Tidak ada gangguan terdeteksi pada titik sampel ini."
                        }
                        LocateError::InsufficientSamples => {
                            "Sampel sebelum titik ini belum cukup untuk analisis satu siklus."
                        }
                        LocateError::UnconfirmedFaultLoop => {
                            "Estimasi lokasi belum tersedia karena arus tanah tidak melewati \
                             ambang."
                        }
                    };
                    ui.label(RichText::new(message).color(theme::MUTED_FOREGROUND));
                }
            }
            ui.label(
                RichText::new(format!(
                    "Parameter: L = {:.1} km · X1 = {:.2} ohm/km",
                    self.line_params.length_km, self.line_params.x1_ohm_per_km
                ))
                .small()
                .monospace()
                .color(theme::MUTED_FOREGROUND),
            );
            ui.add_space(theme::SPACE_SM);
            ui.separator();
            ui.horizontal(|ui| {
                ui_icon(ui, UiIcon::Info, theme::MUTED_FOREGROUND, 18.0);
                ui.label(
                    RichText::new(
                        "Metode reaktansi satu-sisi, tanpa kompensasi urutan-nol. \
                         Perkiraan awal, bukan angka final.",
                    )
                    .small()
                    .color(theme::MUTED_FOREGROUND),
                );
            });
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
        let duration_ms = record.sample_count.saturating_sub(1) as f64 * dt_ms;
        let analysis_time_ms = self.analysis_sample as f64 * dt_ms;
        let start_epoch = record.start_epoch_seconds_local;
        let mut shared_x_bounds = if self.request_plot_reset {
            None
        } else {
            self.waveform_x_bounds
        };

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
        ui.horizontal(|ui| {
            ui.label(RichText::new(&feeder.name).strong().size(18.0));
            if ui
                .button("Zoom +")
                .on_hover_text("Perbesar waktu semua trace")
                .clicked()
            {
                let bounds = shared_x_bounds.unwrap_or([0.0, duration_ms]);
                shared_x_bounds = Some(scale_time_bounds(bounds, 0.8, duration_ms, dt_ms));
            }
            if ui
                .button("Zoom -")
                .on_hover_text("Perkecil waktu semua trace")
                .clicked()
            {
                let bounds = shared_x_bounds.unwrap_or([0.0, duration_ms]);
                shared_x_bounds = Some(scale_time_bounds(bounds, 1.25, duration_ms, dt_ms));
            }
            if ui.button("\u{27F2} Reset Tampilan Grafik").clicked() {
                self.request_plot_reset = true;
                shared_x_bounds = None;
            }
        });
        ui.add_space(theme::SPACE_SM);

        // Time navigation is shared across traces; vertical scale remains
        // independent because each phase can have a different magnitude.
        const PLOT_HEIGHT: f32 = 110.0;
        const CURSOR_SYNC_GROUP: &str = "dfr_waveform_cursor_sync";
        let do_reset = self.request_plot_reset;
        let apply_shared_x_bounds = shared_x_bounds.is_some();
        let mut shared_bounds_changed = false;

        // Keep one shared ruler at the top of the stack, on the chart's
        // light background so its tick labels remain legible.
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
                         time_axis: Option<egui_plot::VPlacement>,
                         shared_x_bounds: &mut Option<[f64; 2]>,
                         shared_bounds_changed: &mut bool| {
            let row_rect = ui.available_rect_before_wrap();
            let mut plot = Plot::new(format!("{id}_{feeder_index}"))
                .height(PLOT_HEIGHT)
                .show_background(true)
                .show_axes([time_axis.is_some(), true])
                .y_axis_min_width(64.0)
                .grid_spacing(egui::Rangef::new(14.0, 220.0))
                .link_cursor(CURSOR_SYNC_GROUP, true, false)
                .allow_zoom(egui::Vec2b::new(true, false))
                .allow_drag(egui::Vec2b::new(true, false))
                .allow_scroll(egui::Vec2b::new(true, false));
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
            let bounds_for_plot = if apply_shared_x_bounds {
                *shared_x_bounds
            } else {
                None
            };
            let response = plot.show(ui, |plot_ui| {
                if let Some([x_min, x_max]) = bounds_for_plot {
                    let current = plot_ui.plot_bounds();
                    let min = current.min();
                    let max = current.max();
                    plot_ui.set_plot_bounds(PlotBounds::from_min_max(
                        [x_min, min[1]],
                        [x_max, max[1]],
                    ));
                }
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
            let visible_bounds = *response.transform.bounds();
            if visible_bounds.is_valid_x() {
                let next_bounds = [visible_bounds.min()[0], visible_bounds.max()[0]];
                if *shared_x_bounds != Some(next_bounds) {
                    *shared_bounds_changed = true;
                    *shared_x_bounds = Some(next_bounds);
                }
            }
            ui.painter().text(
                response.response.rect.right_top() + egui::vec2(-6.0, 2.0),
                egui::Align2::RIGHT_TOP,
                label,
                egui::FontId::monospace(11.0),
                color,
            );
            let divider_y = row_rect.top() + PLOT_HEIGHT;
            ui.painter().line_segment(
                [
                    egui::pos2(row_rect.left(), divider_y),
                    egui::pos2(row_rect.right(), divider_y),
                ],
                egui::Stroke::new(1.0_f32, theme::CHART_DIVIDER),
            );
        };

        // Every channel in one single, unbroken card — grouped by type
        // (all voltages, then all currents, then ground) and ordered
        // R / S / T within each group, flush against each other with no
        // gaps, so it reads as one wrapped block rather than separate
        // pieces.
        egui::ScrollArea::vertical().show(ui, |ui| {
            theme::card().fill(theme::CHART_BACKGROUND).show(ui, |ui| {
                theme::chart_visuals(ui, |ui| {
                    ui.spacing_mut().item_spacing.y = 0.0;
                    plot_row(
                        ui, "vr_plot", "VR (V)", &feeder.vr, theme::PHASE_R,
                        Some(egui_plot::VPlacement::Top),
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui, "vs_plot", "VS (V)", &feeder.vs, theme::PHASE_S, None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui, "vt_plot", "VT (V)", &feeder.vt, theme::PHASE_T, None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui, "ir_plot", "IR (A)", &feeder.ir, theme::PHASE_R, None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui, "is_plot", "IS (A)", &feeder.is, theme::PHASE_S, None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui, "it_plot", "IT (A)", &feeder.it, theme::PHASE_T, None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                    plot_row(
                        ui,
                        "in_plot",
                        "IN \u{2014} arus tanah (A)",
                        &feeder.ground,
                        theme::GROUND,
                        None,
                        &mut shared_x_bounds,
                        &mut shared_bounds_changed,
                    );
                });
            });
        });

        if do_reset {
            self.request_plot_reset = false;
        }
        self.waveform_x_bounds = shared_x_bounds;
        if shared_bounds_changed {
            ui.ctx().request_repaint();
        }
    }
}

/// Maps a classification result to a semantic status color and a plain-text
/// severity label, so the color is never the only signal (text is always
/// shown alongside it).
fn fault_severity(fault_type: &FaultType) -> (egui::Color32, &'static str) {
    match fault_type {
        FaultType::None => (
            theme::STATUS_OK,
            "Normal \u{2014} tidak ada indikasi gangguan",
        ),
        FaultType::SinglePhase(_) => (
            theme::STATUS_WARNING,
            "Arus satu fasa melewati ambang; gangguan tanah belum terkonfirmasi",
        ),
        FaultType::SinglePhaseToGround(_) => (
            theme::STATUS_WARNING,
            "Gangguan terdeteksi \u{2014} 1 fasa ke tanah",
        ),
        FaultType::PhaseToPhase(_, _) => (
            theme::STATUS_WARNING,
            "Gangguan terdeteksi \u{2014} antar fasa",
        ),
        FaultType::DoublePhaseToGround(_, _) => (
            theme::STATUS_DANGER,
            "Gangguan berat \u{2014} 2 fasa ke tanah",
        ),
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
fn section_card(
    ui: &mut egui::Ui,
    title: &str,
    icon: UiIcon,
    icon_color: egui::Color32,
    add_contents: impl FnOnce(&mut egui::Ui),
) {
    theme::card().show(ui, |ui| {
        ui.set_min_width(ui.available_width());
        ui.horizontal(|ui| {
            ui_icon(ui, icon, icon_color, 32.0);
            ui.vertical(|ui| {
                ui.label(
                    RichText::new(title)
                        .strong()
                        .size(18.0)
                        .color(theme::FOREGROUND),
                );
                ui.add_space(theme::SPACE_XS);
                add_contents(ui);
            });
        });
    });
}

fn settings_section_card(
    ui: &mut egui::Ui,
    title: &str,
    icon: UiIcon,
    icon_color: egui::Color32,
    add_contents: impl FnOnce(&mut egui::Ui),
) {
    theme::card().show(ui, |ui| {
        ui.set_min_width(ui.available_width());
        ui.horizontal(|ui| {
            ui_icon(ui, icon, icon_color, 44.0);
            ui.vertical(|ui| {
                ui.label(
                    RichText::new(title)
                        .strong()
                        .size(17.0)
                        .color(theme::FOREGROUND),
                );
                ui.add_space(theme::SPACE_SM);
                ui.allocate_ui_with_layout(
                    egui::vec2(ui.available_width(), 132.0),
                    egui::Layout::top_down(egui::Align::Min),
                    add_contents,
                );
            });
        });
    });
}

fn status_result_card(
    ui: &mut egui::Ui,
    color: egui::Color32,
    icon: UiIcon,
    add_contents: impl FnOnce(&mut egui::Ui),
) {
    theme::status_card(color).show(ui, |ui| {
        ui.horizontal(|ui| {
            ui_icon(ui, icon, color, 48.0);
            ui.add_space(theme::SPACE_SM);
            ui.allocate_ui_with_layout(
                egui::vec2(ui.available_width(), 160.0),
                egui::Layout::top_down(egui::Align::Min),
                add_contents,
            );
        });
    });
}

fn ui_icon(ui: &mut egui::Ui, icon: UiIcon, color: egui::Color32, size: f32) {
    let (rect, _) = ui.allocate_exact_size(egui::vec2(size, size), egui::Sense::hover());
    let painter = ui.painter();
    let scale = size / 40.0;
    let point = |x: f32, y: f32| egui::pos2(rect.left() + x * scale, rect.top() + y * scale);
    let stroke = egui::Stroke::new(2.4 * scale, color);

    match icon {
        UiIcon::Feeder => {
            let top = point(20.0, 3.0);
            let left = point(8.0, 37.0);
            let right = point(32.0, 37.0);
            painter.line_segment([top, left], stroke);
            painter.line_segment([top, right], stroke);
            painter.line_segment([top, point(20.0, 37.0)], stroke);
            for y in [12.0, 20.0, 28.0] {
                let half_width = (y - 3.0) * 0.55;
                let center = point(20.0, y);
                painter.line_segment(
                    [point(20.0 - half_width, y), point(20.0 + half_width, y)],
                    stroke,
                );
                painter.line_segment([point(20.0 - half_width, y), center], stroke);
                painter.line_segment([center, point(20.0 + half_width, y)], stroke);
            }
            painter.line_segment([point(5.0, 17.0), point(35.0, 17.0)], stroke);
            painter.line_segment([point(10.0, 25.0), point(30.0, 25.0)], stroke);
        }
        UiIcon::Parameters => {
            for (y, x) in [(10.0, 13.0), (20.0, 27.0), (30.0, 17.0)] {
                painter.line_segment([point(5.0, y), point(35.0, y)], stroke);
                painter.circle_filled(point(x, y), 3.6 * scale, theme::CARD);
                painter.circle_stroke(point(x, y), 3.6 * scale, stroke);
            }
        }
        UiIcon::Thresholds => {
            painter.add(egui::Shape::closed_line(
                vec![
                    point(20.0, 3.0),
                    point(33.0, 9.0),
                    point(31.0, 24.0),
                    point(20.0, 37.0),
                    point(9.0, 24.0),
                    point(7.0, 9.0),
                ],
                stroke,
            ));
            painter.line_segment([point(14.0, 20.0), point(18.0, 24.0)], stroke);
            painter.line_segment([point(18.0, 24.0), point(27.0, 15.0)], stroke);
        }
        UiIcon::Analysis => {
            for (x, height) in [(7.0, 15.0), (17.0, 25.0), (27.0, 34.0)] {
                painter.rect_filled(
                    egui::Rect::from_min_max(point(x, 37.0 - height), point(x + 7.0, 37.0)),
                    egui::Rounding::same(2.0 * scale),
                    color,
                );
            }
        }
        UiIcon::Classification => {
            painter.circle_stroke(point(20.0, 20.0), 16.0 * scale, stroke);
            painter.line_segment([point(11.0, 20.0), point(17.0, 26.0)], stroke);
            painter.line_segment([point(17.0, 26.0), point(29.0, 13.0)], stroke);
        }
        UiIcon::Location => {
            painter.circle_stroke(point(20.0, 15.0), 10.0 * scale, stroke);
            painter.line_segment([point(11.0, 21.0), point(20.0, 37.0)], stroke);
            painter.line_segment([point(20.0, 37.0), point(29.0, 21.0)], stroke);
        }
        UiIcon::Info => {
            painter.circle_stroke(point(20.0, 20.0), 16.0 * scale, stroke);
            painter.circle_filled(point(20.0, 12.0), 1.8 * scale, color);
            painter.line_segment([point(20.0, 18.0), point(20.0, 29.0)], stroke);
        }
    }
}

fn scale_time_bounds(
    bounds: [f64; 2],
    span_factor: f64,
    duration_ms: f64,
    sample_interval_ms: f64,
) -> [f64; 2] {
    let min_span = (sample_interval_ms * 4.0).max(f64::EPSILON);
    let max_span = (duration_ms.max(min_span) * 1.1).max(min_span);
    let current_span = (bounds[1] - bounds[0]).abs().max(min_span);
    let next_span = (current_span * span_factor).clamp(min_span, max_span);
    let center = (bounds[0] + bounds[1]) / 2.0;
    [center - next_span / 2.0, center + next_span / 2.0]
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
