//! Cheap, offline guess at where a picture came from (screenshots, chat apps), based on its path,
//! format, size and EXIF. Used by the library filters; never used to delete anything by itself.

pub const CATEGORY_NONE: &str = "";
pub const CATEGORY_SCREENSHOT: &str = "screenshot";
/// A screenshot *of* a chat app.
pub const CATEGORY_CHAT_SCREENSHOT: &str = "chat_screenshot";
/// A picture or video saved *from* a chat app.
pub const CATEGORY_CHAT_MEDIA: &str = "chat_media";
/// Bump whenever screenshot / chat-screenshot / text-density detection rules improve so existing
/// libraries automatically refresh their categories and text scores once on startup.
pub const CLASSIFIER_VERSION: u32 = 3;

const SCREENSHOT_WORDS: &[&str] = &[
    "screenshot", "screen shot", "screen_shot", "screencap", "screen_capture",
    "longshot", "scrollshot", "截屏", "截图", "长截屏", "长截图", "截长图", "屏幕快照", "snipaste",
];
const SCREENSHOT_DIRS: &[&str] = &[
    "screenshots", "screenshot", "screen_shots", "截屏", "截图", "屏幕截图", "屏幕快照", "长截屏",
];
/// Android appends the foreground app (package or display name) to screenshot names.
const CHAT_APP_PACKAGES: &[&str] = &[
    "com.tencent.mm", "com.tencent.mobileqq", "com.tencent.tim", "com.tencent.wework",
    "com.alibaba.android.rimet", "com.whatsapp", "org.telegram", "com.ss.android.lark",
    "com.discord", "jp.naver.line.android", "com.facebook.orca", "com.kakao.talk", "com.slack",
];
const CHAT_APP_SUFFIXES: &[&str] = &[
    "wechat", "weixin", "微信", "qq", "tim", "企业微信", "钉钉", "飞书",
    "whatsapp", "telegram", "line", "discord", "slack", "imessage", "messages", "短信", "信息",
];
const CHAT_MEDIA_PREFIXES: &[&str] = &[
    "mmexport", "wx_camera_", "微信图片", "微信视频", "wechat image", "weixin image", "wechatimg",
    "wechat_", "qq图片", "qq视频", "qq_pic", "qq_image", "tim图片",
];
const CHAT_MEDIA_DIRS: &[&str] = &[
    "weixin", "wechat", "micromsg", "微信", "wechat files", "xwechat_files", "qq_images", "qq_video",
    "qqfile_recv", "tencent files", "whatsapp images", "whatsapp video", "telegram images", "telegram video",
];
/// Native portrait widths of iPhone screens: iOS screenshots are PNGs named like photos (IMG_1234.PNG).
const IPHONE_WIDTHS: &[i32] = &[640, 750, 828, 1080, 1125, 1170, 1179, 1206, 1242, 1260, 1284, 1290, 1320];

fn has_chat_app_suffix(stem: &str) -> bool {
    CHAT_APP_SUFFIXES.iter().any(|app| {
        stem.strip_suffix(app)
            .is_some_and(|prefix| prefix.ends_with(['_', '-', ' ']))
    })
}

pub fn classify_source(rel_path: &str, format: &str, width: i32, height: i32, has_camera: bool) -> &'static str {
    let path = rel_path.to_lowercase().replace('\\', "/");
    let (dirs, name) = path.rsplit_once('/').unwrap_or(("", path.as_str()));
    let in_dir = |list: &[&str]| dirs.split('/').any(|d| list.contains(&d));
    let stem = name.rsplit_once('.').map_or(name, |(s, _)| s);

    if SCREENSHOT_WORDS.iter().any(|w| name.contains(w)) || in_dir(SCREENSHOT_DIRS) {
        // "微信截图_…" is WeChat's desktop snipping tool: a screenshot of anything, not of a chat.
        let of_chat = CHAT_APP_PACKAGES.iter().any(|p| name.contains(p)) || has_chat_app_suffix(stem);
        return if of_chat { CATEGORY_CHAT_SCREENSHOT } else { CATEGORY_SCREENSHOT };
    }
    let whatsapp = (name.starts_with("img-") || name.starts_with("vid-")) && name.contains("-wa");
    if whatsapp || CHAT_MEDIA_PREFIXES.iter().any(|p| name.starts_with(p)) || in_dir(CHAT_MEDIA_DIRS) {
        return CATEGORY_CHAT_MEDIA;
    }
    if format == "png" && !has_camera && width > 0 {
        let ratio = f64::from(height) / f64::from(width);
        // Includes tall scrolling screenshots stitched from multiple mobile viewports.
        if IPHONE_WIDTHS.contains(&width) && (1.7..=12.0).contains(&ratio) {
            return CATEGORY_SCREENSHOT;
        }
    }
    CATEGORY_NONE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_screenshots_and_chat_sources() {
        let c = |p: &str| classify_source(p, "jpeg", 0, 0, false);
        assert_eq!(c("DCIM/Screenshots/Screenshot_20230101_120000_com.tencent.mm.jpg"), CATEGORY_CHAT_SCREENSHOT);
        assert_eq!(c("Screenshot_20230101-120000_WeChat.jpg"), CATEGORY_CHAT_SCREENSHOT);
        assert_eq!(c("Screenshot_20230101-120000-飞书.png"), CATEGORY_CHAT_SCREENSHOT);
        assert_eq!(c("Longshot_20260101_120000.png"), CATEGORY_SCREENSHOT);
        assert_eq!(c("手机/截屏/1.jpg"), CATEGORY_SCREENSHOT);
        assert_eq!(c("微信截图_20230101.jpg"), CATEGORY_SCREENSHOT);
        assert_eq!(c("Pictures/WeiXin/mmexport1612345678901.jpg"), CATEGORY_CHAT_MEDIA);
        assert_eq!(c("微信图片_20230101.jpg"), CATEGORY_CHAT_MEDIA);
        assert_eq!(c("IMG-20230101-WA0001.jpg"), CATEGORY_CHAT_MEDIA);
        assert_eq!(c("2023/京都/DSCF1234.jpg"), CATEGORY_NONE);
        assert_eq!(c("Tencent building/IMG_1.jpg"), CATEGORY_NONE);
    }

    #[test]
    fn iphone_png_needs_screen_shape_and_no_camera() {
        assert_eq!(classify_source("IMG_1.PNG", "png", 1170, 2532, false), CATEGORY_SCREENSHOT);
        assert_eq!(classify_source("IMG_2.PNG", "png", 1170, 7800, false), CATEGORY_SCREENSHOT);
        assert_eq!(classify_source("IMG_1.PNG", "png", 1170, 2532, true), CATEGORY_NONE);
        assert_eq!(classify_source("logo.png", "png", 1170, 800, false), CATEGORY_NONE);
        assert_eq!(classify_source("IMG_1.jpg", "jpeg", 1170, 2532, false), CATEGORY_NONE);
    }
}
