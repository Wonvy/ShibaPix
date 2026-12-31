//! Camera RAW files without external tools: finds the JPEG previews cameras store inside them, and
//! their shooting data. Most formats are TIFF files in disguise; CR3 is built like an MP4, and RAF
//! has its own header. The sensor data itself is not developed.

use std::collections::HashSet;
use std::fs::File;
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::path::Path;

use exif::{Context, Field, In, Rational, SRational, Tag, Value, experimental::Writer};

/// Read at once when a file is opened; holds the directories of nearly every camera.
const HEAD_BYTES: u64 = 256 * 1024;
/// Previews with a shorter long edge are not worth showing full screen: look for better ones.
const SMALL_PREVIEW: u32 = 1000;
/// Searched first when a file does not say where its preview is.
const SEARCH_BYTES: u64 = 32 * 1024 * 1024;
const MAX_READ: u64 = 512 * 1024 * 1024;
const MAX_DIRECTORIES: usize = 64;
const MAX_VALUE_BYTES: u64 = 4096;
/// All shooting data together has to fit into one JPEG segment.
const MAX_FIELD_BYTES: u64 = 48 * 1024;

/// A JPEG inside the RAW file.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct Preview {
    at: u64,
    len: u64,
    pub width: u32,
    pub height: u32,
}

impl Preview {
    pub fn long_edge(&self) -> u32 {
        self.width.max(self.height)
    }
}

pub(crate) struct RawFile<R = File> {
    file: R,
    len: u64,
    head: Vec<u8>,
    fields: Vec<Field>,
    field_bytes: u64,
    /// Width and height of the largest picture mentioned, as stored.
    size: (u32, u32),
    /// Where JPEGs should be: position and length.
    pointers: Vec<(u64, u64)>,
    visited: HashSet<u64>,
}

#[derive(Clone, Copy)]
struct Tiff {
    /// Offsets count from here.
    base: u64,
    little: bool,
}

struct Entry {
    tag: u16,
    kind: u16,
    /// Position and length of the value.
    at: u64,
    len: u64,
}

impl RawFile {
    pub fn open(path: &Path) -> Option<Self> {
        Self::new(File::open(path).ok()?)
    }
}

impl<R: Read + Seek> RawFile<R> {
    fn new(mut file: R) -> Option<Self> {
        let len = file.seek(SeekFrom::End(0)).ok()?;
        file.rewind().ok()?;
        let mut head = Vec::new();
        (&mut file).take(HEAD_BYTES).read_to_end(&mut head).ok()?;
        let mut raw = Self {
            file,
            len,
            head,
            fields: Vec::new(),
            field_bytes: 0,
            size: (0, 0),
            pointers: Vec::new(),
            visited: HashSet::new(),
        };
        if raw.head.starts_with(b"FUJIFILMCCD-RAW") {
            raw.read_raf();
        } else if raw.head.get(4..12) == Some(b"ftypcrx ") {
            raw.read_cr3();
        } else if raw.head.starts_with(b"II") || raw.head.starts_with(b"MM") {
            raw.read_tiff(0, Context::Tiff);
        } else if raw.head.starts_with(&[0xFF, 0xD8]) {
            raw.pointers.push((0, len));
        }
        // The preview often carries a complete copy of the shooting data.
        if !raw.has_date() {
            if raw.pointers.is_empty() {
                raw.search(SEARCH_BYTES);
            }
            for (at, _) in raw.pointers.clone() {
                if let Some(base) = raw.exif_in_jpeg(at) {
                    raw.read_tiff(base, Context::Tiff);
                }
            }
        }
        Some(raw)
    }

    /// The shooting data alone, without maker notes and anything that describes the file's layout.
    pub fn exif(&self) -> Option<exif::Exif> {
        if self.fields.is_empty() {
            return None;
        }
        let mut writer = Writer::new();
        self.fields.iter().for_each(|f| writer.push_field(f));
        let mut tiff = Cursor::new(Vec::new());
        writer.write(&mut tiff, true).ok()?;
        exif::Reader::new().read_raw(tiff.into_inner()).ok()
    }

    /// How a picture of the given size from this file has to be turned.
    pub fn orientation_for(&self, width: u32, height: u32) -> u32 {
        let orientation = self
            .fields
            .iter()
            .find(|f| f.tag == Tag::Orientation)
            .and_then(|f| f.value.get_uint(0))
            .filter(|o| (1..=8).contains(o))
            .unwrap_or(1);
        // Sensors are wider than high, so a picture that is not was turned already.
        if orientation >= 5 && height > width { 1 } else { orientation }
    }

    /// Width and height as seen upright.
    pub fn upright_size(&mut self) -> Option<(u32, u32)> {
        if self.size.0 == 0 {
            let largest = self.previews().first().copied()?;
            self.size = (largest.width, largest.height);
        }
        let (w, h) = self.size;
        Some(if self.orientation_for(w, h) >= 5 { (h, w) } else { (w, h) })
    }

    /// The previews in the order to try them for a picture of at least `min_dim`: the smallest that
    /// is large enough, then larger ones, then the rest from large to small.
    pub fn previews_for(&mut self, min_dim: u32) -> Vec<Preview> {
        let mut found = self.previews();
        if found.first().is_none_or(|p| p.long_edge() < min_dim.min(SMALL_PREVIEW)) {
            self.search(SEARCH_BYTES);
            found = self.previews();
            if found.is_empty() && self.len > SEARCH_BYTES {
                self.search(MAX_READ);
                found = self.previews();
            }
        }
        let Some(largest) = found.first().copied() else { return found };
        // Small ones may have black bars to fill another shape.
        let shape = |p: &Preview| f64::from(p.width) / f64::from(p.height);
        found.retain(|p| (shape(p) / shape(&largest) - 1.0).abs() < 0.03);
        let split = found.iter().take_while(|p| p.long_edge() >= min_dim).count();
        found[..split].reverse();
        found
    }

    pub fn read_preview(&mut self, preview: &Preview) -> Option<Vec<u8>> {
        self.read(preview.at, preview.len)
    }

    /// All readable previews, largest first.
    fn previews(&mut self) -> Vec<Preview> {
        let mut found: Vec<Preview> = Vec::new();
        for (at, len) in self.pointers.clone() {
            let len = len.min(self.len.saturating_sub(at));
            if found.iter().any(|p| p.at == at) {
                continue;
            }
            // Shooting data and profiles can push the picture's size far back.
            for part in [64 * 1024, 2 * 1024 * 1024] {
                let Some(bytes) = self.read(at, len.min(part)) else { break };
                match frame(&bytes) {
                    Frame::Picture(width, height) => {
                        found.push(Preview { at, len, width, height });
                        break;
                    }
                    Frame::CutOff if len > part => {}
                    _ => break,
                }
            }
        }
        found.sort_by_key(|p| std::cmp::Reverse((p.long_edge(), p.len)));
        found
    }

    /// Look for JPEGs in the first part of the file.
    fn search(&mut self, bytes: u64) {
        if let Some(part) = self.read(0, self.len.min(bytes)) {
            for (at, len) in find_jpegs(&part) {
                if !self.pointers.iter().any(|(known, _)| *known == at as u64) {
                    self.pointers.push((at as u64, len as u64));
                }
            }
        }
    }

    fn read(&mut self, at: u64, len: u64) -> Option<Vec<u8>> {
        let end = at.checked_add(len).filter(|end| *end <= self.len && len <= MAX_READ)?;
        if end <= self.head.len() as u64 {
            return Some(self.head[at as usize..end as usize].to_vec());
        }
        let mut out = vec![0; len as usize];
        self.file.seek(SeekFrom::Start(at)).ok()?;
        self.file.read_exact(&mut out).ok()?;
        Some(out)
    }

    fn has_date(&self) -> bool {
        self.fields.iter().any(|f| f.tag == Tag::DateTimeOriginal)
    }

    fn offer_size(&mut self, width: u32, height: u32) {
        let area = |(w, h): (u32, u32)| u64::from(w) * u64::from(h);
        if area((width, height)) > area(self.size) && width.max(height) < 100_000 {
            self.size = (width, height);
        }
    }

    // --- TIFF: DNG, CR2, NEF, ARW, ORF, RW2, PEF, SRW, 3FR, IIQ, and shooting data in general ---

    /// `context` says what the first directory holds: CR3 stores each kind on its own.
    fn read_tiff(&mut self, base: u64, context: Context) -> Option<()> {
        let header = self.read(base, 8)?;
        let little = match &header[..2] {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        // The number after the byte order is 42 in a TIFF; Olympus and Panasonic use their own.
        let panasonic = &header[..4] == b"IIU\0";
        let tiff = Tiff { base, little };
        let mut todo = vec![(u64::from(tiff.u32(&header[4..])), context, true)];
        while let Some((offset, context, main)) = todo.pop() {
            if offset == 0 || self.visited.len() >= MAX_DIRECTORIES || !self.visited.insert(base + offset) {
                continue;
            }
            let Some((entries, next)) = self.directory(tiff, offset) else { continue };
            if context == Context::Tiff {
                todo.push((next, Context::Tiff, false));
                self.look_for_pictures(tiff, &entries, panasonic && main);
            }
            for e in &entries {
                let pointer = match (context, e.tag) {
                    (Context::Tiff, 0x014A) => Some(Context::Tiff),
                    (Context::Tiff, 0x8769) => Some(Context::Exif),
                    (Context::Tiff, 0x8825) => Some(Context::Gps),
                    _ => None,
                };
                if let Some(target) = pointer {
                    todo.extend(self.numbers(tiff, e).into_iter().map(|at| (at, target, false)));
                } else if main || context != Context::Tiff {
                    self.add_field(tiff, context, e);
                }
            }
        }
        Some(())
    }

    fn directory(&mut self, tiff: Tiff, offset: u64) -> Option<(Vec<Entry>, u64)> {
        let at = tiff.base + offset;
        let count = u64::from(tiff.u16(&self.read(at, 2)?));
        let bytes = self.read(at + 2, count * 12)?;
        let entries = bytes
            .chunks_exact(12)
            .enumerate()
            .filter_map(|(i, b)| {
                let kind = tiff.u16(&b[2..]);
                let len = u64::from(tiff.u32(&b[4..])) * size_of_kind(kind)?;
                let inline = at + 2 + i as u64 * 12 + 8;
                let value = if len <= 4 { inline } else { tiff.base + u64::from(tiff.u32(&b[8..])) };
                Some(Entry { tag: tiff.u16(b), kind, at: value, len })
            })
            .collect();
        let next = self.read(at + 2 + count * 12, 4).map_or(0, |b| u64::from(tiff.u32(&b)));
        Some((entries, next))
    }

    fn numbers(&mut self, tiff: Tiff, entry: &Entry) -> Vec<u64> {
        if entry.len > MAX_VALUE_BYTES {
            return Vec::new();
        }
        let Some(bytes) = self.read(entry.at, entry.len) else { return Vec::new() };
        match entry.kind {
            3 => bytes.chunks_exact(2).map(|b| u64::from(tiff.u16(b))).collect(),
            4 | 13 => bytes.chunks_exact(4).map(|b| u64::from(tiff.u32(b))).collect(),
            _ => Vec::new(),
        }
    }

    fn look_for_pictures(&mut self, tiff: Tiff, entries: &[Entry], panasonic: bool) {
        let mut one = |tag: u16| {
            let entry = entries.iter().find(|e| e.tag == tag)?;
            match self.numbers(tiff, entry)[..] {
                [number] => Some(number),
                _ => None,
            }
        };
        let (width, height) = (one(0x0100), one(0x0101));
        let compression = one(0x0103);
        let jpeg = one(0x0201).zip(one(0x0202));
        // A picture in one strip, JPEG compressed. Sensor data can look the same, but is lossless.
        let strip = one(0x0111).zip(one(0x0117)).filter(|_| matches!(compression, Some(6 | 7)));
        let borders = [4, 5, 6, 7].map(|tag| one(tag).filter(|_| panasonic));

        for (at, len) in jpeg.into_iter().chain(strip) {
            self.pointers.push((tiff.base + at, len));
        }
        if panasonic {
            if let Some(e) = entries.iter().find(|e| e.tag == 0x002E && e.len > 4) {
                self.pointers.push((e.at, e.len));
            }
            if let [Some(top), Some(left), Some(bottom), Some(right)] = borders {
                self.offer_size(right.saturating_sub(left) as u32, bottom.saturating_sub(top) as u32);
            }
        } else if let Some((w, h)) = width.zip(height) {
            self.offer_size(w as u32, h as u32);
        }
    }

    fn add_field(&mut self, tiff: Tiff, context: Context, entry: &Entry) {
        let mut tag = Tag(context, entry.tag);
        if context == Context::Tiff && tag.description().is_none() {
            tag = Tag(Context::Exif, entry.tag); // some cameras put them all into the first directory
        }
        let about_the_file = context == Context::Tiff
            && matches!(entry.tag, 0x0100..=0x0106 | 0x0111 | 0x0115..=0x0117 | 0x011C | 0x0140..=0x0145 | 0x0201 | 0x0202);
        if tag.description().is_none()
            || tag == Tag::MakerNote
            || about_the_file
            || entry.len > MAX_VALUE_BYTES
            || self.field_bytes + entry.len > MAX_FIELD_BYTES
            || self.fields.iter().any(|f| f.tag == tag)
        {
            return;
        }
        let Some(bytes) = self.read(entry.at, entry.len).filter(|b| !b.is_empty()) else { return };
        let pairs = || bytes.chunks_exact(8).map(|b| (tiff.u32(b), tiff.u32(&b[4..])));
        let value = match entry.kind {
            1 => Value::Byte(bytes),
            2 => {
                let text = bytes.strip_suffix(&[0]).unwrap_or(&bytes);
                Value::Ascii(text.split(|b| *b == 0).map(<[u8]>::to_vec).collect())
            }
            3 => Value::Short(bytes.chunks_exact(2).map(|b| tiff.u16(b)).collect()),
            4 => Value::Long(bytes.chunks_exact(4).map(|b| tiff.u32(b)).collect()),
            5 => Value::Rational(pairs().map(|(num, denom)| Rational { num, denom }).collect()),
            7 => Value::Undefined(bytes, 0),
            10 => Value::SRational(pairs().map(|(n, d)| SRational { num: n as i32, denom: d as i32 }).collect()),
            _ => return,
        };
        self.field_bytes += entry.len;
        self.fields.push(Field { tag, ifd_num: In::PRIMARY, value });
        if entry.tag == 0xA003 || entry.tag == 0xA002 {
            let pixels = |tag| self.fields.iter().find(|f| f.tag == tag).and_then(|f| f.value.get_uint(0));
            if let Some((w, h)) = pixels(Tag::PixelXDimension).zip(pixels(Tag::PixelYDimension)) {
                self.offer_size(w, h);
            }
        }
    }

    /// Where the shooting data of the JPEG at this position starts.
    fn exif_in_jpeg(&mut self, at: u64) -> Option<u64> {
        let bytes = self.read(at, (128 * 1024).min(self.len.saturating_sub(at)))?;
        let mut pos = 2;
        while bytes.starts_with(&[0xFF, 0xD8]) {
            let &[0xFF, marker, hi, lo] = bytes.get(pos..pos + 4)? else { return None };
            if marker == 0xE1 && bytes.get(pos + 4..pos + 10) == Some(b"Exif\0\0") {
                return Some(at + pos as u64 + 10);
            }
            if marker == 0xDA {
                return None;
            }
            pos += 2 + usize::from(u16::from_be_bytes([hi, lo]));
        }
        None
    }

    // --- RAF ---

    fn read_raf(&mut self) -> Option<()> {
        let number = |b: &[u8]| u64::from(u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
        let header = self.read(84, 12)?;
        self.pointers.push((number(&header), number(&header[4..])));
        // A list of records, one of them with the height and width of the picture.
        let at = number(&header[8..]);
        let records = self.read(at, (64 * 1024).min(self.len.checked_sub(at)?))?;
        let mut pos = 4;
        for _ in 0..number(records.get(..4)?).min(1000) {
            let &[t0, t1, s0, s1] = records.get(pos..pos + 4)? else { return None };
            let size = usize::from(u16::from_be_bytes([s0, s1]));
            let data = records.get(pos + 4..pos + 4 + size)?;
            if let (0x0111, &[h0, h1, w0, w1]) = (u16::from_be_bytes([t0, t1]), data) {
                self.offer_size(u16::from_be_bytes([w0, w1]).into(), u16::from_be_bytes([h0, h1]).into());
            }
            pos += 4 + size;
        }
        Some(())
    }

    // --- CR3 ---

    fn read_cr3(&mut self) {
        let mut at = 0;
        for _ in 0..64 {
            let Some(header) = self.read(at, 16.min(self.len.saturating_sub(at))) else { break };
            let Some((kind, skip, len)) = box_header(&header, self.len - at) else { break };
            match &kind {
                b"moov" if len < 16 * 1024 * 1024 => {
                    if let Some(moov) = self.read(at + skip, len - skip) {
                        self.read_moov(&moov, at + skip, 0);
                    }
                }
                // A medium-sized preview.
                b"uuid" if len < 16 * 1024 * 1024 => {
                    if let Some(data) = self.read(at + skip, len - skip) {
                        let start = at + skip;
                        self.pointers.extend(find_jpegs(&data).into_iter().map(|(p, l)| (start + p as u64, l as u64)));
                    }
                }
                _ => {}
            }
            at += len;
        }
    }

    fn read_moov(&mut self, data: &[u8], start: u64, depth: u8) {
        if depth > 6 {
            return;
        }
        let (mut pos, mut length) = (0usize, None);
        while let Some((kind, skip, len)) = data.get(pos..).and_then(|d| box_header(d, d.len() as u64)) {
            let (inner, end) = (pos + skip as usize, pos + len as usize);
            let at = start + inner as u64;
            match &kind {
                b"trak" | b"mdia" | b"minf" | b"stbl" => self.read_moov(&data[inner..end], at, depth + 1),
                b"uuid" if len > skip + 16 => self.read_moov(&data[inner + 16..end], at + 16, depth + 1),
                b"CMT1" => drop(self.read_tiff(at, Context::Tiff)),
                b"CMT2" => drop(self.read_tiff(at, Context::Exif)),
                b"CMT4" => drop(self.read_tiff(at, Context::Gps)),
                // Each track has one sample: the full-size JPEG in the first, sensor data in the others.
                b"stsz" => {
                    let number = |i: usize| data[inner..end].get(i..i + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]));
                    length = number(4).filter(|n| *n > 0).or_else(|| number(12));
                }
                b"co64" => {
                    if let (Some(b), Some(len)) = (data[inner..end].get(8..16), length) {
                        let offset = u64::from_be_bytes(b.try_into().expect("eight bytes"));
                        self.pointers.push((offset, len.into()));
                    }
                }
                _ => {}
            }
            pos = end;
        }
    }
}

impl Tiff {
    fn u16(self, b: &[u8]) -> u16 {
        if self.little { u16::from_le_bytes([b[0], b[1]]) } else { u16::from_be_bytes([b[0], b[1]]) }
    }

    fn u32(self, b: &[u8]) -> u32 {
        let b = [b[0], b[1], b[2], b[3]];
        if self.little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) }
    }
}

fn size_of_kind(kind: u16) -> Option<u64> {
    match kind {
        1 | 2 | 6 | 7 => Some(1),
        3 | 8 => Some(2),
        4 | 9 | 11 | 13 => Some(4),
        5 | 10 | 12 => Some(8),
        _ => None,
    }
}

/// Type, header length and total length of an MP4 box.
fn box_header(bytes: &[u8], available: u64) -> Option<([u8; 4], u64, u64)> {
    let size = u32::from_be_bytes(bytes.get(..4)?.try_into().ok()?);
    let kind = bytes.get(4..8)?.try_into().ok()?;
    let (skip, len) = match size {
        0 => (8, available),
        1 => (16, u64::from_be_bytes(bytes.get(8..16)?.try_into().ok()?)),
        n => (8, u64::from(n)),
    };
    (len >= skip && len <= available).then_some((kind, skip, len))
}

enum Frame {
    Picture(u32, u32),
    CutOff,
    /// Not a JPEG, or one that viewers cannot show, such as lossless sensor data.
    Other,
}

fn frame(jpeg: &[u8]) -> Frame {
    if !jpeg.starts_with(&[0xFF, 0xD8, 0xFF]) {
        return Frame::Other;
    }
    let mut pos = 2;
    loop {
        let Some(&[ff, marker, hi, lo]) = jpeg.get(pos..pos + 4) else { return Frame::CutOff };
        match (ff, marker) {
            (0xFF, 0xFF) => {
                pos += 1;
                continue;
            }
            (0xFF, 0xC0..=0xC2) => {
                let Some(&[bits, h0, h1, w0, w1, parts]) = jpeg.get(pos + 4..pos + 10) else { return Frame::CutOff };
                let (w, h) = (u16::from_be_bytes([w0, w1]), u16::from_be_bytes([h0, h1]));
                let shows = bits == 8 && matches!(parts, 1 | 3) && w > 0 && h > 0;
                return if shows { Frame::Picture(w.into(), h.into()) } else { Frame::Other };
            }
            (0xFF, 0xC4 | 0xDB | 0xDD | 0xE0..=0xEF | 0xFE) => pos += 2 + usize::from(u16::from_be_bytes([hi, lo])),
            _ => return Frame::Other,
        }
    }
}

/// Position and length of the JPEGs in some data.
fn find_jpegs(data: &[u8]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut pos = 0;
    while let Some(next) = data[pos..].windows(3).position(|w| w == [0xFF, 0xD8, 0xFF]) {
        pos += next;
        match matches!(frame(&data[pos..]), Frame::Picture(..)).then(|| jpeg_len(&data[pos..])).flatten() {
            Some(len) => {
                found.push((pos, len));
                pos += len;
            }
            None => pos += 3,
        }
    }
    found
}

/// Up to and including the end marker.
fn jpeg_len(jpeg: &[u8]) -> Option<usize> {
    let mut pos = 2;
    loop {
        // Inside picture data, 0xFF is followed by 0 or a restart marker.
        pos += jpeg.get(pos..)?.iter().position(|b| *b == 0xFF)?;
        match *jpeg.get(pos + 1)? {
            0xD9 => return Some(pos + 2),
            0x00 | 0xD0..=0xD7 => pos += 2,
            0xFF => pos += 1,
            _ => pos += 2 + usize::from(u16::from_be_bytes([*jpeg.get(pos + 2)?, *jpeg.get(pos + 3)?])),
        }
    }
}

#[cfg(test)]
#[path = "raw_tests.rs"]
mod tests;
