use leptos::prelude::*;
use rusqlite::{Connection, params};
use time::OffsetDateTime;

const RANKS: [u64; 4] = [90, 95, 99, 100];

// Milliseconds and decimal kilobytes are bounded by the request and PDF limits.
#[derive(Default)]
struct Histogram(Vec<u64>);
impl Histogram {
    fn add(&mut self, value: usize, count: u64) {
        if self.0.len() <= value {
            self.0.resize(value + 1, 0);
        }
        self.0[value] += count;
    }
}

fn percentiles(histogram: &Histogram) -> Option<[u32; 4]> {
    let total: u64 = histogram.0.iter().sum();
    if total == 0 {
        return None;
    }
    Some(RANKS.map(|p| {
        let rank = (total * p).div_ceil(100);
        let mut seen = 0;
        histogram
            .0
            .iter()
            .position(|count| {
                seen += count;
                seen >= rank
            })
            .unwrap() as u32
    }))
}

#[derive(Default)]
pub struct Metrics {
    days: [Histogram; 14],
    times: Histogram,
    sizes: Histogram,
}
impl Metrics {
    pub fn load(
        db: &Connection,
        owner: i64,
        key: Option<i64>,
        today: i64,
    ) -> rusqlite::Result<Self> {
        let mut result = Self::default();
        let mut query = db.prepare(
            "SELECT day,ms,count FROM render_times
             WHERE key_id IN (SELECT id FROM keys WHERE owner=?1 AND (?2 IS NULL OR id=?2))
             AND day BETWEEN ?3-13 AND ?3",
        )?;
        let mut rows = query.query(params![owner, key, today])?;
        while let Some(row) = rows.next()? {
            let index = (row.get::<_, i64>(0)? + 13 - today) as usize;
            let ms = row.get(1)?;
            let count = row.get(2)?;
            result.days[index].add(ms, count);
            result.times.add(ms, count);
        }
        let mut query = db.prepare(
            "SELECT kb,count FROM pdf_sizes
             WHERE key_id IN (SELECT id FROM keys WHERE owner=?1 AND (?2 IS NULL OR id=?2))
             AND day BETWEEN ?3-13 AND ?3",
        )?;
        let mut rows = query.query(params![owner, key, today])?;
        while let Some(row) = rows.next()? {
            result.sizes.add(row.get(0)?, row.get(1)?);
        }
        Ok(result)
    }
    pub fn time_p95(&self) -> String {
        percentiles(&self.times).map_or_else(|| "—".into(), |v| format!("{} ms", v[1]))
    }
    pub fn size_p95(&self) -> String {
        match percentiles(&self.sizes).map(|v| v[1]) {
            None => "—".into(),
            Some(0) => "<1 kb".into(),
            Some(kb) => format!("{kb} kb"),
        }
    }
    pub fn chart(&self, today: i64) -> impl IntoView + use<> {
        let days = self.days.each_ref().map(percentiles);
        let max = (self.times.0.len().saturating_sub(1) as u32)
            .max(4)
            .div_ceil(4)
            * 4;
        let x = |i: usize| 58 + i * 69;
        let y = move |ms: u32| 148.0 - 136.0 * ms as f64 / max as f64;
        view! {
            <div class="plot latency">
                <div class="row">
                    <h2>"render time · ms"</h2>
                    <div class="legend">
                        {RANKS
                            .into_iter()
                            .map(|rank| {
                                view! { <span class=format!("p{rank}")>{format!("p{rank}")}</span> }
                            })
                            .collect_view()}
                    </div>
                </div>
                {if self.times.0.is_empty() {
                    view! { <p class="no-times">"no successful render times in this period"</p> }
                        .into_any()
                } else {
                    view! {
                        <svg
                            viewBox="0 0 980 182"
                            role="img"
                            aria-label="daily render time percentiles in milliseconds"
                        >
                            {(0..=4)
                                .map(|i| {
                                    let ms = max / 4 * i;
                                    view! {
                                        <line
                                            x1="48"
                                            x2="964"
                                            y1=y(ms)
                                            y2=y(ms)
                                            stroke="currentColor"
                                            stroke-dasharray="3 4"
                                        />
                                        <text x="40" y=y(ms) + 4.0 text-anchor="end">
                                            {ms}
                                        </text>
                                    }
                                })
                                .collect_view()}
                            {RANKS
                                .into_iter()
                                .enumerate()
                                .map(|(j, rank)| {
                                    let mut path = String::new();
                                    let mut command = 'M';
                                    for (i, day) in days.iter().enumerate() {
                                        if let Some(values) = day {
                                            path.push_str(
                                                &format!("{command}{} {:.2}", x(i), y(values[j])),
                                            );
                                            command = 'L';
                                        } else {
                                            command = 'M';
                                        }
                                    }
                                    view! {
                                        <g class=format!("p{rank}")>
                                            <path
                                                d=path
                                                fill="none"
                                                stroke="currentColor"
                                                stroke-width="2"
                                            />
                                            {days
                                                .iter()
                                                .enumerate()
                                                .filter_map(|(i, day)| {
                                                    day.map(|v| {
                                                        view! {
                                                            <circle cx=x(i) cy=y(v[j]) r="3" fill="currentColor" />
                                                        }
                                                    })
                                                })
                                                .collect_view()}
                                        </g>
                                    }
                                })
                                .collect_view()}
                            {days
                                .iter()
                                .enumerate()
                                .map(|(i, day)| {
                                    let date = OffsetDateTime::from_unix_timestamp(
                                            (today - 13 + i as i64) * 86400,
                                        )
                                        .unwrap()
                                        .date();
                                    let detail = day
                                        .map_or_else(
                                            || "no renders".into(),
                                            |v| {
                                                format!(
                                                    "p90 {} · p95 {} · p99 {} · p100 {} ms",
                                                    v[0],
                                                    v[1],
                                                    v[2],
                                                    v[3],
                                                )
                                            },
                                        );
                                    view! {
                                        <text
                                            x=x(i)
                                            y="174"
                                            text-anchor="middle"
                                            data-date=date.to_string()
                                        >
                                            {format!("{:02}/{:02}", date.day(), date.month() as u8)}
                                        </text>
                                        <rect
                                            class="day"
                                            data-values=detail.clone()
                                            x=x(i) - 34
                                            y="0"
                                            width="69"
                                            height="180"
                                            fill="transparent"
                                        >
                                            <title>{format!("{date}: {detail}")}</title>
                                        </rect>
                                    }
                                })
                                .collect_view()}
                        </svg>
                    }
                        .into_any()
                }}
            </div>
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weighted_ranks_across_days_and_keys() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE keys(id,owner); INSERT INTO keys VALUES(1,1),(2,1),(3,2);
            CREATE TABLE render_times(key_id,day,ms,count);
            INSERT INTO render_times VALUES(1,1,10,90),(2,14,20,5),(2,14,30,4),(2,14,40,1),
            (1,0,500,1000),(3,14,600,1000);
            CREATE TABLE pdf_sizes(key_id,day,kb,count);
            INSERT INTO pdf_sizes VALUES(1,1,72,94),(2,14,72,1),(2,14,900,5),
            (1,0,3000,1000),(3,14,5000,1000);",
        )
        .unwrap();
        let all = Metrics::load(&db, 1, None, 14).unwrap();
        assert_eq!(percentiles(&all.times), Some([10, 20, 30, 40]));
        assert_eq!(percentiles(&all.days[1]), None);
        assert_eq!(all.size_p95(), "72 kb");
        let key = Metrics::load(&db, 1, Some(2), 14).unwrap();
        assert_eq!(key.time_p95(), "40 ms");
        assert_eq!(key.size_p95(), "900 kb");
        let other = Metrics::load(&db, 1, Some(3), 14).unwrap();
        assert_eq!(other.time_p95(), "—");
        assert_eq!(other.size_p95(), "—");
    }
}
