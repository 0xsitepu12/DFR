use dfr_core::load_record;

#[test]
fn parses_real_sample_record() {
    let bytes = std::fs::read("tests/fixtures/sample.zip").expect("fixture should exist");
    let record = load_record(&bytes).expect("record should parse");

    assert_eq!(record.station_name, "GI RANTAU PRAPAT");
    assert_eq!(record.sample_count, 33640);
    assert_eq!(record.sample_rate_hz, 25600.0);
    assert_eq!(record.line_frequency_hz, 50.0);
    assert_eq!(record.analog_channels.len(), 18);
    assert_eq!(record.digital_channels.len(), 64);

    let vr1 = record
        .analog("VR LABUAN BILIK 1")
        .expect("VR LABUAN BILIK 1 channel should exist");
    assert_eq!(vr1.samples.len(), 33640);
    assert_eq!(vr1.unit, "V");
    // First sample value confirmed by manual inspection of the raw bytes.
    assert!((vr1.samples[0] - 60665.72).abs() < 0.1);

    let in2 = record
        .analog("IN LABUAN BILIK 2")
        .expect("IN LABUAN BILIK 2 channel should exist");
    // Neutral current should be small under normal load, unlike the ~kV/kA
    // range of the main phase channels.
    assert!(in2.samples[0].abs() < 50.0);

    for ch in &record.digital_channels {
        assert_eq!(ch.states.len(), 33640, "{} has wrong sample count", ch.name);
    }
}

#[test]
fn decodes_the_trip_and_breaker_sequence() {
    let bytes = std::fs::read("tests/fixtures/sample.zip").expect("fixture should exist");
    let record = load_record(&bytes).expect("record should parse");
    let changes = |name: &str| {
        let channel = record.digital(name).expect("digital channel should exist");
        dfr_core::digital::state_changes(&channel.states, 26)
    };

    // Trigger at sample 12 800 (25,6 kHz). Trip R from −4,1 ms to +94,9 ms; the breaker pole
    // opens at +32,9 ms and stays open. A 0,5 ms flicker at −20,6 ms is ignored.
    assert_eq!(record.trigger_sample_index, 12800);
    assert_eq!(changes("TRIP PHASA R LABUAN BILIK 1"), [12695, 15229]);
    assert_eq!(changes("CB OPEN PHASA R LABUAN BILIK 1"), [13642]);
}
