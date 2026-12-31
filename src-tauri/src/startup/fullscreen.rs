use std::cell::{Cell, RefCell};
use std::ptr::NonNull;
use std::rc::Rc;

use block2::RcBlock;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2_app_kit::{NSWindow, NSWindowDidExitFullScreenNotification};
use objc2_foundation::{NSNotification, NSNotificationCenter};

type Observer = Retained<ProtocolObject<dyn NSObjectProtocol>>;

pub fn keep_keyboard(window: &tauri::WebviewWindow) {
    let page = window.clone();
    let _ = window.with_webview(move |platform| {
        let Some(window) = (unsafe { platform.ns_window().cast::<NSWindow>().as_ref() }) else {
            return;
        };
        let block = RcBlock::new(move |_: NonNull<NSNotification>| {
            let page = page.clone();
            std::thread::spawn(move || {
                let _ = AsRef::<tauri::Webview>::as_ref(&page).set_focus();
            });
        });
        let window: &AnyObject = window.as_ref();
        unsafe {
            NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                Some(window),
                None,
                &block,
            );
        }
    });
}

pub fn leave(window: &tauri::WebviewWindow, done: impl FnOnce() + Send + 'static) {
    let _ = window.with_webview(move |platform| {
        let Some(window) = (unsafe { platform.ns_window().cast::<NSWindow>().as_ref() }) else {
            return;
        };
        let center = NSNotificationCenter::defaultCenter();
        let observer = Rc::new(RefCell::new(None::<Observer>));
        let done = Cell::new(Some(done));
        let block = {
            let (center, observer) = (center.clone(), observer.clone());
            RcBlock::new(move |_: NonNull<NSNotification>| {
                if let Some(observer) = observer.take() {
                    unsafe { center.removeObserver((*observer).as_ref()) };
                }
                if let Some(done) = done.take() {
                    done();
                }
            })
        };
        let window: &AnyObject = window.as_ref();
        observer.replace(Some(unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(NSWindowDidExitFullScreenNotification),
                Some(window),
                None,
                &block,
            )
        }));
    });
    let _ = window.set_fullscreen(false);
}
