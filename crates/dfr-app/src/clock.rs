//! Formats a Unix epoch timestamp (already in the station's local time
//! zone, per the recording's own `StartTimeSecondsLocal`) as a calendar
//! date/time, without pulling in a date-time crate. The civil-from-days
//! algorithm is Howard Hinnant's well-known constant-time formula
//! (http://howardhinnant.github.io/date_algorithms.html).

/// `(year, month, day)` for the given number of days since 1970-01-01.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64; // [0, 146096]
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365; // [0, 399]
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100); // [0, 365]
    let mp = (5 * doy + 2) / 153; // [0, 11]
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32; // [1, 31]
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32; // [1, 12]
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d)
}

struct DateTime {
    year: i64,
    month: u32,
    day: u32,
    hour: u32,
    minute: u32,
    second: u32,
    millisecond: u32,
}

fn decompose(epoch_seconds: f64) -> DateTime {
    let total_ms = (epoch_seconds * 1000.0).round() as i64;
    let days = total_ms.div_euclid(86_400_000);
    let ms_of_day = total_ms.rem_euclid(86_400_000) as u32;
    let (year, month, day) = civil_from_days(days);
    DateTime {
        year,
        month,
        day,
        hour: ms_of_day / 3_600_000,
        minute: (ms_of_day / 60_000) % 60,
        second: (ms_of_day / 1_000) % 60,
        millisecond: ms_of_day % 1_000,
    }
}

/// `dd/mm/yyyy HH:MM:SS.mmm`, for a prominent "actual time" readout.
pub fn format_datetime(epoch_seconds: f64) -> String {
    let t = decompose(epoch_seconds);
    format!(
        "{:02}/{:02}/{:04} {:02}:{:02}:{:02}.{:03}",
        t.day, t.month, t.year, t.hour, t.minute, t.second, t.millisecond
    )
}

/// `HH:MM:SS.mmm` only, compact enough for a plot axis tick label.
pub fn format_time_of_day(epoch_seconds: f64) -> String {
    let t = decompose(epoch_seconds);
    format!("{:02}:{:02}:{:02}.{:03}", t.hour, t.minute, t.second, t.millisecond)
}
