use std::cell::{Cell, RefCell};
use std::ffi::c_void;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::ptr::{null, null_mut};
use std::rc::Rc;
use std::sync::mpsc::{sync_channel, Receiver};
use std::time::{Duration, Instant};

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::MainThreadMarker;
use objc2_app_kit::{NSImage, NSWindow};
use objc2_core_foundation::{CFData, CFRetained, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    kCGColorSpaceDisplayP3, CGBitmapContextCreate, CGBitmapInfo, CGColorRenderingIntent,
    CGColorSpace, CGContext, CGDataProvider, CGImage, CGImageAlphaInfo,
};
use objc2_foundation::{NSDate, NSDefaultRunLoopMode, NSError, NSRunLoop, NSString};
use objc2_quartz_core::{CALayer, CATransaction};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};

const FILE: &str = "window.png";
const VIEW: &str = "view";
const RESUME: &str = "resume";
const QUIT_BUDGET: Duration = Duration::from_millis(1500);

const LIVE_VIEW: &str = "window.__L8GIT_LIVE_VIEW__?.() ?? ''";

pub struct Picture {
    image: CFRetained<CGImage>,
    width: usize,
    height: usize,
    pub resume: Option<String>,
}

unsafe impl Send for Picture {}

struct Pixels {
    bytes: Vec<u8>,
    width: usize,
    height: usize,
}

#[derive(serde::Deserialize)]
struct Page {
    state: super::StartupState,
    live: bool,
    resume: Option<String>,
}

struct Shot {
    page: Page,
    pixels: Option<Pixels>,
}

thread_local! {
    static COVER: RefCell<Option<Retained<CALayer>>> = const { RefCell::new(None) };
    static WEBVIEW: RefCell<Option<Retained<WKWebView>>> = const { RefCell::new(None) };
}

fn color_space() -> Option<CFRetained<CGColorSpace>> {
    CGColorSpace::with_name(Some(unsafe { kCGColorSpaceDisplayP3 }))
}

fn opaque_rgb() -> CGBitmapInfo {
    CGBitmapInfo(CGImageAlphaInfo::NoneSkipLast.0)
}

fn decode(path: &Path, view: &str) -> Option<(Pixels, Option<String>)> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = png::Decoder::new(BufReader::new(file)).read_info().ok()?;
    let info = reader.info();
    let text = |keyword| {
        info.utf8_text
            .iter()
            .find(|chunk| chunk.keyword == keyword)?
            .get_text()
            .ok()
    };
    if text(VIEW)? != view || info.color_type != png::ColorType::Rgba {
        return None;
    }
    let resume = text(RESUME);
    let (width, height) = (info.width as usize, info.height as usize);
    let mut bytes = vec![0; reader.output_buffer_size()?];
    reader.next_frame(&mut bytes).ok()?;
    (bytes.len() == width * height * 4).then_some((
        Pixels {
            bytes,
            width,
            height,
        },
        resume,
    ))
}

fn encode(pixels: &Pixels, view: &str, resume: Option<&str>) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(1 << 20);
    let mut encoder = png::Encoder::new(&mut out, pixels.width as u32, pixels.height as u32);
    encoder.set_color(png::ColorType::Rgba);
    encoder.set_depth(png::BitDepth::Eight);
    encoder.set_compression(png::Compression::Fast);
    encoder.add_itxt_chunk(VIEW.into(), view.into()).ok()?;
    if let Some(resume) = resume {
        encoder.add_itxt_chunk(RESUME.into(), resume.into()).ok()?;
    }
    let mut writer = encoder.write_header().ok()?;
    writer.write_image_data(&pixels.bytes).ok()?;
    writer.finish().ok()?;
    Some(out)
}

fn to_image(pixels: &Pixels) -> Option<CFRetained<CGImage>> {
    let data = CFData::from_bytes(&pixels.bytes);
    let provider = CGDataProvider::with_cf_data(Some(&data))?;
    unsafe {
        CGImage::new(
            pixels.width,
            pixels.height,
            8,
            32,
            pixels.width * 4,
            color_space().as_deref(),
            opaque_rgb(),
            Some(&provider),
            null(),
            false,
            CGColorRenderingIntent::RenderingIntentDefault,
        )
    }
}

pub fn load(dir: &Path, view: &str) -> Receiver<Option<Picture>> {
    let (sender, receiver) = sync_channel(1);
    let path = dir.join(FILE);
    let view = view.to_owned();
    std::thread::spawn(move || {
        let picture = decode(&path, &view).and_then(|(pixels, resume)| {
            Some(Picture {
                image: to_image(&pixels)?,
                width: pixels.width,
                height: pixels.height,
                resume,
            })
        });
        let _ = sender.send(picture);
    });
    receiver
}

fn cover(window: &NSWindow, picture: &Picture) {
    let Some(content) = window.contentView() else {
        return;
    };
    let scale = window.backingScaleFactor();
    let bounds = content.bounds();
    let pixels = |points: f64| (points * scale).round() as usize;
    if pixels(bounds.size.width) != picture.width || pixels(bounds.size.height) != picture.height {
        return;
    }
    content.setWantsLayer(true);
    let Some(host) = content.layer() else {
        return;
    };
    let layer = CALayer::new();
    let image: &AnyObject = picture.image.as_ref();
    unsafe { layer.setContents(Some(image)) };
    layer.setContentsScale(scale);
    layer.setFrame(bounds);
    layer.setOpaque(true);
    layer.setZPosition(1000.0);
    host.addSublayer(&layer);
    COVER.set(Some(layer));
}

pub fn attach(window: &tauri::WebviewWindow, picture: Option<Picture>) {
    let _ = window.with_webview(move |platform| {
        let webview = unsafe { Retained::retain(platform.inner().cast::<WKWebView>()) };
        if let (Some(window), Some(picture)) = (
            unsafe { platform.ns_window().cast::<NSWindow>().as_ref() },
            &picture,
        ) {
            cover(window, picture);
        }
        WEBVIEW.set(webview);
    });
}

pub fn uncover() {
    if let Some(layer) = COVER.take() {
        CATransaction::begin();
        CATransaction::setDisableActions(true);
        layer.removeFromSuperlayer();
        CATransaction::commit();
    }
}

fn read_pixels(image: &NSImage) -> Option<Pixels> {
    let image = unsafe { image.CGImageForProposedRect_context_hints(null_mut(), None, None) }?;
    let (width, height) = (CGImage::width(Some(&image)), CGImage::height(Some(&image)));
    if width == 0 || height == 0 {
        return None;
    }
    let mut bytes = vec![0u8; width * height * 4];
    let context = unsafe {
        CGBitmapContextCreate(
            bytes.as_mut_ptr().cast::<c_void>(),
            width,
            height,
            8,
            width * 4,
            color_space().as_deref(),
            opaque_rgb().0,
        )
    }?;
    let area = CGRect::new(
        CGPoint::new(0.0, 0.0),
        CGSize::new(width as f64, height as f64),
    );
    CGContext::draw_image(Some(&context), area, Some(&image));
    drop(context);
    let mut samples = bytes.as_chunks::<4>().0.iter().step_by(991);
    let first = samples.next()?;
    if samples.all(|sample| sample[..3] == first[..3]) {
        return None;
    }
    bytes
        .iter_mut()
        .skip(3)
        .step_by(4)
        .for_each(|alpha| *alpha = 255);
    Some(Pixels {
        bytes,
        width,
        height,
    })
}

fn snapshot(done: impl FnOnce(Option<Shot>) + 'static) {
    let uncovered = COVER.with_borrow(Option::is_none);
    let Some(webview) = WEBVIEW.with_borrow(Clone::clone).filter(|_| uncovered) else {
        done(None);
        return;
    };
    let done = Rc::new(Cell::new(Some(done)));
    let source = webview.clone();
    let named = RcBlock::new(move |answer: *mut AnyObject, _error: *mut NSError| {
        let page = unsafe { answer.as_ref() }
            .and_then(|answer| answer.downcast_ref::<NSString>())
            .and_then(|answer| serde_json::from_str::<Page>(&answer.to_string()).ok());
        let live = page.as_ref().is_some_and(|page| page.live);
        let Some(mtm) = MainThreadMarker::new().filter(|_| live) else {
            if let Some(done) = done.take() {
                done(page.map(|page| Shot { page, pixels: None }));
            }
            return;
        };
        let done = done.clone();
        let page = Cell::new(page);
        let taken = RcBlock::new(move |image: *mut NSImage, _error: *mut NSError| {
            if let Some(done) = done.take() {
                let pixels = unsafe { image.as_ref() }.and_then(read_pixels);
                done(page.take().map(|page| Shot { page, pixels }));
            }
        });
        unsafe {
            let config = WKSnapshotConfiguration::new(mtm);
            config.setAfterScreenUpdates(false);
            source.takeSnapshotWithConfiguration_completionHandler(Some(&config), &taken);
        }
    });
    unsafe {
        webview.evaluateJavaScript_completionHandler(&NSString::from_str(LIVE_VIEW), Some(&named))
    };
}

fn save(dir: &Path, version: &str, shot: &Shot) {
    let view = super::versioned(version, &shot.page.state.view);
    let png = shot
        .pixels
        .as_ref()
        .and_then(|pixels| encode(pixels, &view, shot.page.resume.as_deref()));
    if let Some(png) = png {
        let _ = super::write_private(dir, FILE, &png);
    }
}

pub fn capture(dir: PathBuf, version: String, done: impl FnOnce() + 'static) {
    snapshot(move |shot| {
        done();
        if let Some(shot) = shot {
            std::thread::spawn(move || save(&dir, &version, &shot));
        }
    });
}

pub fn capture_now(dir: &Path, version: &str) -> Option<super::StartupState> {
    let result = Rc::new(RefCell::new(None));
    let slot = result.clone();
    snapshot(move |shot| {
        slot.replace(Some(shot));
    });
    if let Some(window) =
        WEBVIEW.with_borrow(|webview| webview.as_ref().and_then(|webview| webview.window()))
    {
        window.orderOut(None);
    }
    let deadline = Instant::now() + QUIT_BUDGET;
    while result.borrow().is_none() && Instant::now() < deadline {
        let step = NSDate::dateWithTimeIntervalSinceNow(0.01);
        NSRunLoop::currentRunLoop().runMode_beforeDate(unsafe { NSDefaultRunLoopMode }, &step);
    }
    let shot = result.take().flatten()?;
    save(dir, version, &shot);
    Some(shot.page.state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn saved_picture_only_opens_for_the_same_view() {
        let dir = std::env::temp_dir().join(format!("l8git-picture-{}", std::process::id()));
        let bytes: Vec<u8> = (0..6u8).flat_map(|n| [n, 2 * n, 3 * n, 255]).collect();
        let mut shot = Shot {
            page: serde_json::from_str(
                r#"{"state":{"repo":"/r","hideT3Checkpoints":true,"theme":"dark","view":"drepo ü"},"live":true,"resume":"{}"}"#,
            )
            .unwrap(),
            pixels: Some(Pixels {
                bytes: bytes.clone(),
                width: 3,
                height: 2,
            }),
        };
        save(&dir, "1.2.3", &shot);
        shot.pixels = None;
        save(&dir, "1.2.3", &shot);
        let (read, resume) = decode(&dir.join(FILE), "1.2.3 drepo ü").unwrap();
        assert_eq!(resume, shot.page.resume);
        assert_eq!((read.width, read.height), (3, 2));
        assert_eq!(read.bytes, bytes);
        assert!(to_image(&read).is_some());
        assert!(decode(&dir.join(FILE), "1.2.4 drepo ü").is_none());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
