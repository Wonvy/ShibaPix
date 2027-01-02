//! Split ASR segment output into readable, timestamped sentence cues.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Cue {
    pub start: f64,
    pub end: f64,
    pub text: String,
}

const MAX_WIDTH: usize = 76;
const SOFT_WIDTH: usize = 36;
const MIN_WIDTH: usize = 8;

fn width(c: char) -> usize {
    if wide(c) { 2 } else { 1 }
}

fn wide(c: char) -> bool {
    matches!(u32::from(c),
        0x1100..=0x115F | 0x2E80..=0x303E | 0x3041..=0x33FF | 0x3400..=0x4DBF
        | 0x4E00..=0x9FFF | 0xA000..=0xA4CF | 0xAC00..=0xD7A3 | 0xF900..=0xFAFF
        | 0xFE30..=0xFE4F | 0xFF00..=0xFF60 | 0xFFE0..=0xFFE6 | 0x20000..=0x3FFFD)
}

fn sentence_end(c: char) -> bool {
    matches!(c, '。' | '！' | '？' | '!' | '?' | '…' | '．')
}

fn clause_end(c: char) -> bool {
    matches!(c, '，' | ',' | '、' | '；' | ';' | '：' | ':')
}

fn closer(c: char) -> bool {
    matches!(
        c,
        '”' | '’' | '」' | '』' | '）' | ')' | '》' | '"' | '\'' | '】' | ']'
    ) || sentence_end(c)
        || c == '.'
}

fn has_words(text: &str) -> bool {
    text.chars().any(|c| c.is_alphanumeric())
}

fn timed_chars(
    text: &str,
    tokens: &[String],
    timestamps: Option<&[f32]>,
    duration: f64,
) -> Vec<(char, f64)> {
    let squeeze = |s: &str| -> String { s.chars().filter(|c| !c.is_whitespace()).collect() };
    if let Some(times) = timestamps
        && !tokens.is_empty()
        && times.len() == tokens.len()
    {
        let pieces: Vec<String> = tokens.iter().map(|t| t.replace('▁', " ")).collect();
        let joined: String = pieces.concat();
        if squeeze(&joined) == squeeze(text) {
            let mut out = Vec::with_capacity(joined.len());
            for (piece, &t) in pieces.iter().zip(times) {
                let t = f64::from(t).clamp(0.0, duration.max(0.0));
                out.extend(piece.chars().map(|c| (c, t)));
            }
            return out;
        }
    }
    let chars: Vec<char> = text.chars().collect();
    let n = chars.len().max(1) as f64;
    chars
        .into_iter()
        .enumerate()
        .map(|(i, c)| (c, duration * i as f64 / n))
        .collect()
}

fn sentences(chars: &[(char, f64)]) -> Vec<(usize, usize)> {
    let mut ranges = Vec::new();
    let mut from = 0usize;
    let mut w = 0usize;
    let mut i = 0usize;
    while i < chars.len() {
        let c = chars[i].0;
        w += width(c);
        let next = chars.get(i + 1).map(|x| x.0);
        let period = c == '.' && next.is_none_or(char::is_whitespace);
        if (sentence_end(c) || period) && w >= MIN_WIDTH {
            let mut end = i + 1;
            while end < chars.len() && closer(chars[end].0) {
                end += 1;
            }
            ranges.push((from, end));
            from = end;
            i = end;
            w = 0;
        } else {
            i += 1;
        }
    }
    if from < chars.len() {
        ranges.push((from, chars.len()));
    }
    ranges
}

fn break_long(chars: &[(char, f64)], a: usize, b: usize, out: &mut Vec<(usize, usize)>) {
    let mut from = a;
    loop {
        let rest: usize = chars[from..b].iter().map(|x| width(x.0)).sum();
        if rest <= MAX_WIDTH {
            if from < b {
                out.push((from, b));
            }
            return;
        }
        let target = rest / rest.div_ceil(MAX_WIDTH);
        let mut w = 0usize;
        let mut clause: Option<(usize, usize)> = None;
        let mut space: Option<(usize, usize)> = None;
        let mut even: Option<usize> = None;
        for (i, &(c, _)) in chars.iter().enumerate().take(b).skip(from) {
            w += width(c);
            if w > MAX_WIDTH {
                break;
            }
            if clause_end(c) && w >= SOFT_WIDTH.min(target) {
                let off = w.abs_diff(target);
                if clause.is_none_or(|(_, best)| off <= best) {
                    clause = Some((i + 1, off));
                }
            }
            if c.is_whitespace() {
                let off = w.abs_diff(target);
                if space.is_none_or(|(_, best)| off <= best) {
                    space = Some((i + 1, off));
                }
            }
            if even.is_none() && w >= target {
                even = Some(i + 1);
            }
        }
        let cut = clause
            .or(space)
            .map(|(i, _)| i)
            .or(even)
            .unwrap_or(b)
            .clamp(from + 1, b);
        out.push((from, cut));
        from = cut;
    }
}

pub fn split(
    start: f64,
    duration: f64,
    text: &str,
    tokens: &[String],
    timestamps: Option<&[f32]>,
) -> Vec<Cue> {
    let text = text.trim();
    if !has_words(text) {
        return Vec::new();
    }
    let chars = timed_chars(text, tokens, timestamps, duration);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for (a, b) in sentences(&chars) {
        break_long(&chars, a, b, &mut ranges);
    }

    let mut cues: Vec<Cue> = Vec::new();
    for (a, b) in ranges {
        let slice = &chars[a..b];
        let (Some(first), Some(last)) = (
            slice.iter().position(|x| !x.0.is_whitespace()),
            slice.iter().rposition(|x| !x.0.is_whitespace()),
        ) else {
            continue;
        };
        let part = &slice[first..=last];
        let text: String = part.iter().map(|x| x.0).collect();
        if !has_words(&text) {
            if let Some(prev) = cues.last_mut() {
                prev.text.push_str(&text);
            }
            continue;
        }
        let t0 = part[0].1;
        cues.push(Cue {
            start: start + t0,
            end: start + duration,
            text,
        });
    }
    for i in 1..cues.len() {
        let next = cues[i].start;
        cues[i - 1].end = next.max(cues[i - 1].start);
    }
    cues
}

/// Join cues into clean paragraph text (inserting spaces between Latin segments, none between CJK).
pub fn join_text(cues: &[Cue]) -> String {
    let mut out = String::new();
    for cue in cues {
        let part = cue.text.trim();
        if part.is_empty() {
            continue;
        }
        if !out.is_empty() {
            let prev = out.chars().last().unwrap_or(' ');
            let next = part.chars().next().unwrap_or(' ');
            if !(wide(prev) || wide(next) || prev.is_whitespace() || next.is_whitespace()) {
                out.push(' ');
            }
        }
        out.push_str(part);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn splits_and_joins_chinese_and_english() {
        let cues = split(
            10.0,
            6.0,
            "今天天气很好。我们去散步吧！",
            &[],
            None,
        );
        assert_eq!(cues.len(), 2);
        assert_eq!(cues[0].text, "今天天气很好。");
        assert_eq!(cues[1].text, "我们去散步吧！");
        assert_eq!(join_text(&cues), "今天天气很好。我们去散步吧！");

        let en = split(0.0, 5.0, "Hello world. How are you doing today?", &[], None);
        assert_eq!(en.len(), 2);
        assert_eq!(join_text(&en), "Hello world. How are you doing today?");
    }
}
