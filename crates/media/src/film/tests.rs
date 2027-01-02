use super::*;
use image::Rgb;

fn tools(dir: &Path) -> Tools {
    Tools { cache_dir: dir.join("cache"), ffmpeg: None }
}

fn photo(dir: &Path, name: &str, size: (u32, u32), color: [u8; 3]) -> Scene {
    let path = dir.join(name);
    RgbImage::from_pixel(size.0, size.1, Rgb(color)).save(&path).unwrap();
    let source = Source::Photo { path, format: "png".into(), focus: None };
    Scene { source, length_ms: 1_000, caption: String::new(), sound: true, transition: Transition::Fade }
}

fn film(scenes: Vec<Scene>) -> Film {
    let (title, subtitle) = (String::new(), String::new());
    Film { width: 320, height: 180, scenes, title, subtitle, music: None, credit: String::new() }
}

fn close(a: &Rgb<u8>, b: [u8; 3], by: i32) -> bool {
    a.0.iter().zip(b).all(|(a, b)| (i32::from(*a) - i32::from(b)).abs() <= by)
}

/// Whether this computer can make videos at all.
fn can_write() -> bool {
    cfg!(windows) || crate::resolve_binary(None, "ffmpeg").is_some()
}

#[test]
fn scenes_overlap_while_they_fade() {
    let list = places(&[2_000, 1_000, 3_000], true);
    assert_eq!(list[0], Place { start: 0, length: 60, fade_in: 0, fade_out: 10, transition_in: Transition::Cut });
    assert_eq!(list[1], Place { start: 50, length: 30, fade_in: 10, fade_out: 10, transition_in: Transition::Fade });
    assert_eq!(list[2], Place { start: 70, length: 90, fade_in: 10, fade_out: 0, transition_in: Transition::Fade });
    assert_eq!(duration_ms(&[2_000, 1_000, 3_000], true), 5_333);
    assert_eq!(duration_ms(&[2_000, 1_000, 3_000], false), 6_000);
    assert_eq!(duration_ms(&[], true), 0);
    assert_eq!(places(&[0], true)[0].length, MIN_FRAMES);

    // Mixed per-scene transitions: Cut has no overlap, SlideLeft overlaps.
    let mixed = places_for(&[
        (2_000, Transition::Fade),
        (1_000, Transition::Cut),
        (3_000, Transition::SlideLeft),
    ]);
    assert_eq!(mixed[0].fade_out, 0);
    assert_eq!(mixed[1].start, 60);
    assert_eq!(mixed[1].fade_out, 10);
    assert_eq!(mixed[2].start, 80);
    assert_eq!(mixed[2].transition_in, Transition::SlideLeft);
    assert_eq!(
        duration_ms_for(&[
            (2_000, Transition::Fade),
            (1_000, Transition::Cut),
            (3_000, Transition::SlideLeft),
        ]),
        5_666
    );
}

#[test]
fn transition_effects_produce_expected_frames() {
    let red = RgbImage::from_pixel(120, 80, Rgb([220, 20, 20]));
    let blue = RgbImage::from_pixel(120, 80, Rgb([20, 40, 220]));

    // Dip to black hits black at midpoint
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::FadeBlack, 0.5);
    assert!(close(img.get_pixel(60, 40), [0, 0, 0], 2));

    // Slide left puts outgoing on left and incoming on right at midpoint
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::SlideLeft, 0.5);
    assert!(close(img.get_pixel(10, 40), [220, 20, 20], 2));
    assert!(close(img.get_pixel(110, 40), [20, 40, 220], 2));

    // Slide right puts incoming on left and outgoing on right at midpoint
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::SlideRight, 0.5);
    assert!(close(img.get_pixel(10, 40), [20, 40, 220], 2));
    assert!(close(img.get_pixel(110, 40), [220, 20, 20], 2));

    // Slide up puts outgoing on top and incoming on bottom at midpoint
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::SlideUp, 0.5);
    assert!(close(img.get_pixel(60, 10), [220, 20, 20], 2));
    assert!(close(img.get_pixel(60, 70), [20, 40, 220], 2));

    // Wipe left reveals incoming from the right
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::WipeLeft, 0.5);
    assert!(close(img.get_pixel(10, 40), [220, 20, 20], 2));
    assert!(close(img.get_pixel(110, 40), [20, 40, 220], 2));

    // Cross zoom blends both at midpoint
    let mut img = red.clone();
    paint::transition(&mut img, &blue, Transition::Zoom, 0.5);
    let mid = img.get_pixel(60, 40);
    assert!(mid.0[0] > 90 && mid.0[2] > 90, "{mid:?}");
}

#[test]
fn the_credit_is_seen_at_the_end_only() {
    let dir = tempfile::tempdir().unwrap();
    // Large enough for thin fonts, too.
    let scene = Scene { length_ms: 9_000, ..photo(dir.path(), "a.png", (1280, 720), [40, 40, 40]) };
    let credit = "\"Walk\" Someone\nCC BY 4.0".into();
    let film = Film { width: 1280, height: 720, credit, ..film(vec![scene]) };
    if text::credit(&film.credit, (1280, 720)).is_none() {
        return; // no font here
    }
    let bright = |ms| {
        let img = still(&film, ms, &tools(dir.path())).unwrap();
        let rows: Vec<u32> = img.enumerate_pixels().filter(|(.., p)| p.0[0] > 150).map(|(_, y, _)| y).collect();
        (rows.len(), rows.into_iter().max().unwrap_or(0))
    };
    assert_eq!(bright(4_000).0, 0);
    let (dots, lowest) = bright(7_000);
    assert!(dots > 300 && lowest < 240, "{dots} {lowest}");
}

#[test]
fn wide_pictures_are_cut_and_tall_ones_kept_whole() {
    let dir = tempfile::tempdir().unwrap();
    let mut scenes = vec![
        photo(dir.path(), "wide.png", (400, 300), [200, 30, 30]),
        photo(dir.path(), "tall.png", (300, 800), [30, 30, 200]),
    ];
    scenes[1].transition = Transition::Cut;
    let cut_film = film(scenes.clone());
    let first = still(&cut_film, 500, &tools(dir.path())).unwrap();
    assert!(close(first.get_pixel(2, 2), [200, 30, 30], 3) && close(first.get_pixel(160, 90), [200, 30, 30], 3));
    let second = still(&cut_film, 1_500, &tools(dir.path())).unwrap();
    assert!(close(second.get_pixel(160, 90), [30, 30, 200], 3));
    assert!(close(second.get_pixel(5, 90), [16, 16, 111], 4), "a darker copy beside it: {:?}", second.get_pixel(5, 90));
    // Halfway from one to the other.
    scenes[1].transition = Transition::Fade;
    let soft = film(scenes);
    let mixed = still(&soft, 830, &tools(dir.path())).unwrap();
    let middle = mixed.get_pixel(160, 90);
    assert!(middle.0[0] > 60 && middle.0[2] > 60, "{middle:?}");
}

#[test]
fn titles_and_captions_are_readable_and_fit() {
    if text::title("a", "", (320, 180)).is_none() {
        return; // no font here
    }
    let dir = tempfile::tempdir().unwrap();
    let mut scene = photo(dir.path(), "a.png", (1280, 720), [90, 120, 90]);
    scene.length_ms = 6_000;
    scene.caption = "A caption that is much too long for one line of this very small film, really".into();
    let film = Film { width: 1280, height: 720, title: "Kyoto 2026".into(), ..film(vec![scene]) };
    let bright = |img: &RgbImage, rows: std::ops::Range<u32>| {
        rows.flat_map(|y| (0..1280).map(move |x| (x, y))).filter(|(x, y)| img.get_pixel(*x, *y).0[1] > 230).count()
    };
    let with_title = still(&film, 1_500, &tools(dir.path())).unwrap();
    let (title, caption) = (bright(&with_title, 280..440), bright(&with_title, 540..700));
    assert!(title > 1_000 && caption > 1_000, "{title} {caption}");
    let later = still(&film, 4_500, &tools(dir.path())).unwrap();
    assert_eq!(bright(&later, 280..440), 0);
    assert!((0..720).all(|y| close(later.get_pixel(1, y), [90, 120, 90], 3)), "nothing runs over the edge");
}

#[test]
fn writes_a_video_that_can_be_read_again() {
    if !can_write() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let mut scenes = vec![
        photo(dir.path(), "a.png", (320, 180), [200, 40, 40]),
        photo(dir.path(), "b.png", (320, 180), [40, 60, 200]),
    ];
    let source = Source::Photo { path: dir.path().join("gone.png"), format: "png".into(), focus: None };
    scenes.push(Scene { source, ..scenes[0].clone() });
    let out = dir.path().join("out.mp4");
    let progress = std::cell::RefCell::new(Vec::new());
    let done = render(&film(scenes), &out, &tools(dir.path()), &|p| {
        progress.borrow_mut().push(p);
        true
    });
    let done = done.unwrap().unwrap();
    assert_eq!((done.duration_ms, done.problems.len()), (1_666, 1), "{done:?}");
    assert!(progress.borrow().is_sorted() && progress.borrow().last().unwrap() > &0.95);

    // As a part of another film, colours and times are still right.
    let clip = |from_ms| Scene {
        source: Source::Clip { path: out.clone(), from_ms },
        length_ms: 600,
        caption: String::new(),
        sound: true,
        transition: Transition::Cut,
    };
    let second = film(vec![clip(0), clip(1_000)]);
    let red = still(&second, 300, &tools(dir.path())).unwrap();
    assert!(close(red.get_pixel(160, 90), [200, 40, 40], 12), "{:?}", red.get_pixel(160, 90));
    let blue = still(&second, 900, &tools(dir.path())).unwrap();
    assert!(close(blue.get_pixel(160, 90), [40, 60, 200], 12), "{:?}", blue.get_pixel(160, 90));
    let again = dir.path().join("again.mp4");
    let done = render(&second, &again, &tools(dir.path()), &|_| true).unwrap().unwrap();
    assert_eq!((done.duration_ms, done.problems.len()), (1_200, 0), "{done:?}");

    let stopped = render(&second, &dir.path().join("no.mp4"), &tools(dir.path()), &|p| p < 0.3).unwrap();
    assert!(stopped.is_none());
}

#[test]
fn zooming_in_ends_where_it_should() {
    let canvas = RgbImage::from_fn(346, 194, |x, y| Rgb([(x * 255 / 345) as u8, (y * 255 / 193) as u8, 9]));
    let mut out = RgbImage::new(320, 180);
    paint::zoom(&canvas, (0.0, 1.0), 0.0, &mut out);
    assert!(close(out.get_pixel(0, 0), [0, 0, 9], 1) && close(out.get_pixel(319, 179), [255, 255, 9], 1));
    paint::zoom(&canvas, (0.0, 1.0), 1.0, &mut out);
    assert!(close(out.get_pixel(0, 179), [0, 255, 9], 1) && close(out.get_pixel(319, 0), [236, 18, 9], 2), "{:?}", out.get_pixel(319, 0));
}

#[test]
fn rgba_to_nv12_matches_rgb_to_nv12_and_streams_mp4() {
    let (w, h) = (160u32, 90u32);
    let mut rgb = RgbImage::new(w, h);
    let mut rgba = vec![0u8; (w * h * 4) as usize];
    for y in 0..h {
        for x in 0..w {
            let r = ((x * 255) / w) as u8;
            let g = ((y * 255) / h) as u8;
            let b = 140u8;
            rgb.put_pixel(x, y, Rgb([r, g, b]));
            let off = ((y * w + x) * 4) as usize;
            rgba[off] = r;
            rgba[off + 1] = g;
            rgba[off + 2] = b;
            rgba[off + 3] = 255;
        }
    }
    let (mut nv12_rgb, mut nv12_rgba) = (Vec::new(), Vec::new());
    paint::to_nv12(&rgb, &mut nv12_rgb);
    paint::rgba_to_nv12(&rgba, w, h, &mut nv12_rgba);
    assert_eq!(nv12_rgb, nv12_rgba);

    if !can_write() {
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let out = dir.path().join("trail.mp4");
    let mut writer = VideoStreamWriter::create(&out, w, h, 30, &tools(dir.path())).unwrap();
    for _ in 0..15 {
        writer.write_rgba(&rgba).unwrap();
    }
    writer.finish().unwrap();
    let meta = std::fs::metadata(&out).unwrap();
    assert!(meta.len() > 500, "expected non-empty MP4, got {} bytes", meta.len());
}

/// FILES=folder OUT=file.mp4 [MUSIC=file] [HEIGHT=2160] cargo test -p shibapix-media film -- --ignored --nocapture
#[test]
#[ignore]
fn try_on_real_files() {
    let var = |name: &str| std::env::var(name).ok().map(PathBuf::from);
    let mut files: Vec<_> = std::fs::read_dir(var("FILES").unwrap()).unwrap().map(|e| e.unwrap().path()).collect();
    files.sort();
    let scenes = files
        .into_iter()
        .map(|path| {
            let clip = path.extension().is_some_and(|e| e == "mp4");
            let source = if clip {
                Source::Clip { path: path.clone(), from_ms: 0 }
            } else {
                Source::Photo { path: path.clone(), format: "jpeg".into(), focus: None }
            };
            Scene { source, length_ms: 3_000, caption: name(&path), sound: true, transition: Transition::Fade }
        })
        .collect();
    let (title, subtitle) = ("京都的秋天".into(), "2026年10月3日 – 10月5日".into());
    let height: u32 = std::env::var("HEIGHT").map_or(1080, |h| h.parse().unwrap());
    let film = Film { width: height * 16 / 9, height, scenes, title, subtitle, music: var("MUSIC"), credit: std::env::var("CREDIT").unwrap_or_default() };
    let (start, tools) = (std::time::Instant::now(), tools(&std::env::temp_dir()));
    let mut reel = Reel::new(&film, &tools);
    let mut nv12 = Vec::new();
    for frame in 0..reel.frames() {
        paint::to_nv12(reel.draw(frame), &mut nv12);
        if frame % 90 == 60 {
            println!("frame {frame} after {:?}", start.elapsed());
        }
    }
    println!("only drawn: {:?}", start.elapsed());
    let start = std::time::Instant::now();
    let out = var("OUT").unwrap();
    println!("{:?} in {:?}", render(&film, &out, &tools, &|_| true).unwrap(), start.elapsed());
    for at in [1_500, 2_750, 6_000] {
        still(&film, at, &tools).unwrap().save(out.with_extension(format!("{at}.jpg"))).unwrap();
    }
}
