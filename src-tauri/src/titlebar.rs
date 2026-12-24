use block2::RcBlock;
use objc2::{rc::Retained, runtime::ProtocolObject};
use objc2_app_kit::{NSView, NSViewFrameDidChangeNotification, NSWindow, NSWindowButton};
use objc2_foundation::{NSNotification, NSNotificationCenter, NSObjectProtocol};
use std::ptr::NonNull;
use tauri::Manager;

pub struct TitlebarObserver(Retained<ProtocolObject<dyn NSObjectProtocol>>);

impl Drop for TitlebarObserver {
    fn drop(&mut self) {
        // SAFETY: the retained token was registered with this center on the main thread.
        unsafe { NSNotificationCenter::defaultCenter().removeObserver((*self.0).as_ref()) }
    }
}

// AppKit can reset the standard buttons without redrawing Tao's content view,
// for example when macOS swaps the window-sharing indicator in or out.
pub fn observe(window: &tauri::WebviewWindow) -> Option<TitlebarObserver> {
    objc2::MainThreadMarker::new()?;
    let x = window
        .app_handle()
        .config()
        .app
        .windows
        .iter()
        .find(|w| w.label == window.label())?
        .traffic_light_position
        .as_ref()?
        .x;
    // SAFETY: Tauri owns this NSWindow throughout the main-thread Ready callback.
    let ns = unsafe { &*window.ns_window().ok()?.cast::<NSWindow>() };
    let close = ns.standardWindowButton(NSWindowButton::CloseButton)?;
    let changed = RcBlock::new(move |note: NonNull<NSNotification>| {
        // SAFETY: AppKit supplies a live notification for this synchronous callback.
        let Some(button) = (unsafe { note.as_ref() })
            .object()
            .and_then(|o| o.downcast::<NSView>().ok())
        else {
            return;
        };
        if (button.frame().origin.x - x).abs() < 0.5 {
            return;
        }
        let Some(window) = button.window() else {
            return;
        };
        if window
            .styleMask()
            .contains(objc2_app_kit::NSWindowStyleMask::FullScreen)
        {
            return;
        }
        if let Some(view) = window.contentView() {
            view.setNeedsDisplay(true);
        }
    });
    close.setPostsFrameChangedNotifications(true);
    // SAFETY: filter to this AppKit button and deliver on the posting (main) thread.
    let token = unsafe {
        NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(NSViewFrameDidChangeNotification),
            Some(&close),
            None,
            &changed,
        )
    };
    Some(TitlebarObserver(token))
}
