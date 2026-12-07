//! PDF export straight to a file (M5-4, docs/ux.md UX-8).
//!
//! `window.print()` hands the page to the system's print sheet, and on every
//! platform that sheet decides the paper: the printer's default, not the page
//! setup the author chose. Erti's pages are boxes of a fixed size drawn on
//! screen, so a sheet of any other size cuts each one at the wrong place and
//! the running heads walk down the PDF a little further on every page. The
//! sheet also never says where it saved, so there was no folder to show.
//!
//! So the webview prints itself to a file here, through each platform's own
//! print-to-file: `NSPrintOperation` saving to a URL on macOS, WebKitGTK's
//! print operation on the "Print to File" printer on Linux, and WebView2's
//! `PrintToPdf` on Windows. The sheet is exactly the page box the editor drew,
//! with no margin of its own when the page box draws one.
//!
//! No path comes from the webview. The PDF is written to Erti's own cache
//! folder and its bytes are returned; the webview writes them wherever the
//! save dialog said, through the same fs scope as the Word export. So this
//! command can't be used to write anywhere at all (SEC-1).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine;
use serde::Deserialize;
use tauri::{Manager, Webview};
use tokio::sync::oneshot;

use crate::ipc::{AppError, ErrorKind};

/// The sheet to print on, in inches, which is what every platform's print
/// settings take or convert from without rounding.
#[derive(Clone, Copy, Debug, PartialEq, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfPage {
    pub width_in: f64,
    pub height_in: f64,
    /// The printer's margin on every side: zero while the editor's page box
    /// draws the margin itself, which is the doubled-margin bug otherwise.
    pub margin_in: f64,
}

impl PdfPage {
    /// Refuses a sheet no paper is: the numbers reach the platform's print
    /// settings, which don't all say no to a negative or enormous page.
    pub fn check(&self) -> Result<(), AppError> {
        let within = |n: f64, low: f64, high: f64| n.is_finite() && n >= low && n <= high;
        let fits = 2.0 * self.margin_in < self.width_in.min(self.height_in);
        if within(self.width_in, 1.0, 20.0)
            && within(self.height_in, 1.0, 20.0)
            && within(self.margin_in, 0.0, 3.0)
            && fits
        {
            Ok(())
        } else {
            Err(AppError::new(
                ErrorKind::InvalidInput,
                "That page size can\u{2019}t be printed. Choose a paper in Page setup and try again.",
            ))
        }
    }
}

/// What the platform said once it had finished: `Err` holds its own words.
type Done = Result<(), String>;

/// Long enough for a book on a slow machine; short enough that a print
/// operation that never reports back doesn't leave the export hanging.
const TIMEOUT: Duration = Duration::from_secs(180);

/// One export at a time in this process: two print operations on one webview
/// would interleave, and WebView2 refuses a second while one is pending.
static PRINTING: AtomicBool = AtomicBool::new(false);

struct Printing;

impl Printing {
    fn start() -> Result<Self, AppError> {
        if PRINTING.swap(true, Ordering::AcqRel) {
            return Err(AppError::new(
                ErrorKind::Conflict,
                "A PDF is already being written. Try again once it\u{2019}s done.",
            ));
        }
        Ok(Printing)
    }
}

impl Drop for Printing {
    fn drop(&mut self) {
        PRINTING.store(false, Ordering::Release);
    }
}

/// Print the window's page to a PDF, and return the PDF base64-encoded.
#[tauri::command]
#[specta::specta]
pub async fn print_to_pdf(webview: Webview, page: PdfPage) -> Result<String, AppError> {
    page.check()?;
    let printing = Printing::start()?;

    let cache = webview
        .app_handle()
        .path()
        .app_cache_dir()
        .map_err(AppError::internal)?;
    let dir = export_dir(&cache);
    tokio::fs::create_dir_all(&dir)
        .await
        .map_err(|e| AppError::from_io(&e, &dir))?;
    let file = dir.join("export.pdf");

    let (done, finished) = oneshot::channel::<Done>();
    let target = file.clone();
    if let Err(error) =
        webview.with_webview(move |platform| platform::print(platform, target, page, done))
    {
        let _ = tokio::fs::remove_dir_all(&dir).await;
        return Err(AppError::internal(error));
    }

    collect(finished, file, dir, printing, TIMEOUT).await
}

/// A folder of this export's own, so nothing another export writes, in this
/// window or another Erti's, or late after giving up, can pass for its PDF.
fn export_dir(cache: &Path) -> PathBuf {
    static EXPORTS: AtomicU64 = AtomicU64::new(0);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| since.as_nanos());
    cache.join("pdf-export").join(format!(
        "{}-{}-{nanos}",
        std::process::id(),
        EXPORTS.fetch_add(1, Ordering::Relaxed)
    ))
}

/// Wait up to `patience` for the platform, and read what it wrote.
///
/// The platform's print operation can't be called off once it has started, so
/// it's waited for by a task of its own, which holds the one-at-a-time guard
/// and the export's folder until the platform says it has finished. Giving up
/// stops only the caller waiting: another export can't start on the webview
/// while this one is still printing, and the folder is removed once nothing
/// will write to it.
async fn collect(
    finished: oneshot::Receiver<Done>,
    file: PathBuf,
    dir: PathBuf,
    printing: Printing,
    patience: Duration,
) -> Result<String, AppError> {
    let (answer, answered) = oneshot::channel();
    tauri::async_runtime::spawn(async move {
        let outcome = match finished.await {
            Err(_) => Err(AppError::internal(
                "the print operation ended without reporting",
            )),
            Ok(Err(said)) => Err(AppError::new(
                ErrorKind::Internal,
                format!("The PDF couldn\u{2019}t be written: {said}"),
            )),
            Ok(Ok(())) => read(&file).await,
        };
        let _ = tokio::fs::remove_dir_all(&dir).await;
        drop(printing);
        // Nobody to tell if the caller has stopped waiting.
        let _ = answer.send(outcome);
    });

    match tokio::time::timeout(patience, answered).await {
        Err(_) => Err(AppError::new(
            ErrorKind::Internal,
            "The PDF wasn\u{2019}t finished after three minutes, so Erti stopped waiting. \
             Another can\u{2019}t start until this one ends.",
        )),
        Ok(Err(_)) => Err(AppError::internal("the PDF export stopped unexpectedly")),
        Ok(Ok(outcome)) => outcome,
    }
}

async fn read(file: &Path) -> Result<String, AppError> {
    let bytes = tokio::fs::read(file)
        .await
        .map_err(|e| AppError::from_io(&e, file))?;
    // A platform that says it succeeded and wrote nothing, or wrote something
    // else, is caught here rather than in the writer's PDF reader.
    if !bytes.starts_with(b"%PDF-") {
        return Err(AppError::internal(
            "the print operation finished without writing a PDF",
        ));
    }
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[cfg(target_os = "macos")]
mod platform {
    //! `NSPrintOperation` with its job disposition set to save: what the print
    //! sheet's "Save as PDF" does, without the sheet.

    use std::cell::{Cell, RefCell};
    use std::ffi::c_void;
    use std::path::PathBuf;

    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObject};
    use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::{
        NSPrintInfo, NSPrintJobSavingURL, NSPrintOperation, NSPrintSaveJob, NSWindow,
    };
    use objc2_foundation::{NSSize, NSString, NSURL};
    use objc2_web_kit::WKWebView;
    use tauri::webview::PlatformWebview;
    use tokio::sync::oneshot::Sender;

    use super::{Done, PdfPage};

    const POINTS_PER_INCH: f64 = 72.0;

    pub struct Ivars {
        done: Cell<Option<Sender<Done>>>,
    }

    define_class!(
        /// Told by AppKit when the operation has run: the only signal that the
        /// file is complete, since WebKit prints from another process.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "ErtiPdfExportDelegate"]
        #[ivars = Ivars]
        struct Delegate;

        impl Delegate {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn did_run(&self, _operation: &NSPrintOperation, success: Bool, _context: *mut c_void) {
                if let Some(done) = self.ivars().done.take() {
                    let _ = done.send(if success.as_bool() {
                        Ok(())
                    } else {
                        Err("macOS said the print operation didn\u{2019}t complete.".into())
                    });
                }
            }
        }
    );

    impl Delegate {
        fn new(mtm: MainThreadMarker, done: Sender<Done>) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(Ivars {
                done: Cell::new(Some(done)),
            });
            unsafe { msg_send![super(this), init] }
        }
    }

    thread_local! {
        /// AppKit doesn't keep the delegate alive, so this does, until the
        /// next export replaces it (one at a time, so this one is done).
        static DELEGATE: RefCell<Option<Retained<Delegate>>> = const { RefCell::new(None) };
    }

    pub fn print(platform: PlatformWebview, file: PathBuf, page: PdfPage, done: Sender<Done>) {
        let Some(mtm) = MainThreadMarker::new() else {
            let _ = done.send(Err(
                "the webview wasn\u{2019}t reached on the main thread".into()
            ));
            return;
        };

        // SAFETY: Tauri hands over the window's live WKWebView and NSWindow, on
        // the main thread (checked above), for the length of this call.
        unsafe {
            let webview: &WKWebView = &*platform.inner().cast();
            let window: &NSWindow = &*platform.ns_window().cast();

            let info = NSPrintInfo::new();
            info.setPaperSize(NSSize::new(
                page.width_in * POINTS_PER_INCH,
                page.height_in * POINTS_PER_INCH,
            ));
            let margin = page.margin_in * POINTS_PER_INCH;
            info.setTopMargin(margin);
            info.setBottomMargin(margin);
            info.setLeftMargin(margin);
            info.setRightMargin(margin);
            // The page box is exactly one sheet wide; centring would only move
            // it by the rounding in the paper's size.
            info.setHorizontallyCentered(false);
            info.setVerticallyCentered(false);
            info.setJobDisposition(NSPrintSaveJob);
            let url = NSURL::fileURLWithPath(&NSString::from_str(&file.to_string_lossy()));
            let url: &AnyObject = &url;
            info.dictionary().insert(NSPrintJobSavingURL, url);

            let operation = webview.printOperationWithPrintInfo(&info);
            operation.setShowsPrintPanel(false);
            operation.setShowsProgressPanel(false);

            let delegate = Delegate::new(mtm, done);
            let target: &AnyObject = &delegate;
            // Modal for the window, not `runOperation`: WKWebView prints from
            // its content process, and a synchronous run returns blank pages.
            operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(
                window,
                Some(target),
                Some(sel!(printOperationDidRun:success:contextInfo:)),
                std::ptr::null_mut(),
            );
            DELEGATE.with(|slot| slot.replace(Some(delegate)));
        }
    }
}

#[cfg(target_os = "linux")]
mod platform {
    //! WebKitGTK's print operation, sent to GTK's "Print to File" printer
    //! without the dialog.

    use std::cell::RefCell;
    use std::ffi::{CStr, CString};
    use std::path::PathBuf;
    use std::rc::Rc;

    use tauri::webview::PlatformWebview;
    use tokio::sync::oneshot::Sender;
    use webkit2gtk::glib;
    use webkit2gtk::{PrintOperation, PrintOperationExt};

    use super::{Done, PdfPage};

    /// The file printer's name, which GTK translates: "In Datei drucken" in a
    /// German session. Looked up the way GTK names it, in GTK's own catalogue,
    /// so the printer is found in every language.
    fn file_printer() -> String {
        let domain = CString::new("gtk30").expect("no NUL");
        let name = CString::new("Print to File").expect("no NUL");
        // SAFETY: both strings are NUL-terminated and outlive the call; glib
        // returns a string it owns, or the one it was given, which is copied.
        unsafe {
            let translated = glib::ffi::g_dgettext(domain.as_ptr(), name.as_ptr());
            CStr::from_ptr(translated).to_string_lossy().into_owned()
        }
    }

    pub fn print(platform: PlatformWebview, file: PathBuf, page: PdfPage, done: Sender<Done>) {
        let uri = match glib::filename_to_uri(&file, None) {
            Ok(uri) => uri,
            Err(error) => {
                let _ = done.send(Err(error.to_string()));
                return;
            }
        };

        let paper = gtk::PaperSize::new_custom(
            "erti",
            "Erti",
            page.width_in,
            page.height_in,
            gtk::Unit::Inch,
        );

        let setup = gtk::PageSetup::new();
        setup.set_orientation(gtk::PageOrientation::Portrait);
        setup.set_paper_size(&paper);
        setup.set_top_margin(page.margin_in, gtk::Unit::Inch);
        setup.set_bottom_margin(page.margin_in, gtk::Unit::Inch);
        setup.set_left_margin(page.margin_in, gtk::Unit::Inch);
        setup.set_right_margin(page.margin_in, gtk::Unit::Inch);

        let settings = gtk::PrintSettings::new();
        settings.set_printer(&file_printer());
        settings.set_orientation(gtk::PageOrientation::Portrait);
        settings.set_paper_size(&paper);
        settings.set(gtk::PRINT_SETTINGS_OUTPUT_FILE_FORMAT, Some("pdf"));
        settings.set(gtk::PRINT_SETTINGS_OUTPUT_URI, Some(&uri));

        let operation = PrintOperation::new(&platform.inner());
        operation.set_page_setup(&setup);
        operation.set_print_settings(&settings);

        // "failed" comes before "finished" when it fails; the first one says.
        let done = Rc::new(RefCell::new(Some(done)));
        {
            let done = done.clone();
            operation.connect_failed(move |_, error| {
                if let Some(done) = done.borrow_mut().take() {
                    let _ = done.send(Err(error.to_string()));
                }
            });
        }
        operation.connect_finished(move |_| {
            if let Some(done) = done.borrow_mut().take() {
                let _ = done.send(Ok(()));
            }
        });
        operation.print();
    }
}

#[cfg(windows)]
mod platform {
    //! WebView2's `PrintToPdf`, which is Chromium's "Save as PDF" without the
    //! preview, and without the date and URL Chromium prints in the margins.

    use std::cell::RefCell;
    use std::path::PathBuf;
    use std::rc::Rc;

    use tauri::webview::PlatformWebview;
    use tokio::sync::oneshot::Sender;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Environment6, ICoreWebView2_7, COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows_core::{Interface, HSTRING};

    use super::{Done, PdfPage};

    pub fn print(platform: PlatformWebview, file: PathBuf, page: PdfPage, done: Sender<Done>) {
        let done = Rc::new(RefCell::new(Some(done)));
        let finish = {
            let done = done.clone();
            move |outcome: Done| {
                if let Some(done) = done.borrow_mut().take() {
                    let _ = done.send(outcome);
                }
            }
        };
        let on_complete = finish.clone();

        // SAFETY: COM calls on the window's own WebView2, on its UI thread.
        let started = unsafe {
            (|| -> windows_core::Result<()> {
                let webview = platform
                    .controller()
                    .CoreWebView2()?
                    .cast::<ICoreWebView2_7>()?;
                let settings = platform
                    .environment()
                    .cast::<ICoreWebView2Environment6>()?
                    .CreatePrintSettings()?;
                settings.SetOrientation(COREWEBVIEW2_PRINT_ORIENTATION_PORTRAIT)?;
                settings.SetPageWidth(page.width_in)?;
                settings.SetPageHeight(page.height_in)?;
                settings.SetMarginTop(page.margin_in)?;
                settings.SetMarginBottom(page.margin_in)?;
                settings.SetMarginLeft(page.margin_in)?;
                settings.SetMarginRight(page.margin_in)?;
                settings.SetScaleFactor(1.0)?;
                settings.SetShouldPrintBackgrounds(true)?;
                settings.SetShouldPrintSelectionOnly(false)?;
                settings.SetShouldPrintHeaderAndFooter(false)?;

                let handler =
                    PrintToPdfCompletedHandler::create(Box::new(move |result, written| {
                        on_complete(match result {
                            Err(error) => Err(error.message()),
                            Ok(()) if !written => {
                                Err("WebView2 said the PDF wasn\u{2019}t written.".into())
                            }
                            Ok(()) => Ok(()),
                        });
                        Ok(())
                    }));
                webview.PrintToPdf(&HSTRING::from(file.as_os_str()), &settings, &handler)
            })()
        };
        if let Err(error) = started {
            finish(Err(error.message()));
        }
    }
}

#[cfg(not(any(target_os = "macos", target_os = "linux", windows)))]
mod platform {
    use std::path::PathBuf;

    use tauri::webview::PlatformWebview;
    use tokio::sync::oneshot::Sender;

    use super::{Done, PdfPage};

    pub fn print(_: PlatformWebview, _: PathBuf, _: PdfPage, done: Sender<Done>) {
        let _ = done.send(Err(
            "PDF export isn\u{2019}t available on this system.".into()
        ));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn page(width_in: f64, height_in: f64, margin_in: f64) -> PdfPage {
        PdfPage {
            width_in,
            height_in,
            margin_in,
        }
    }

    // M5-4 AC-2: the sheet reaches the platform only if it's one.
    #[test]
    fn takes_every_paper_erti_offers() {
        // Letter, A4 and Legal as the editor draws them (96 px to the inch),
        // with and without a printer margin.
        for (w, h) in [(8.5, 11.0), (794.0 / 96.0, 1122.0 / 96.0), (8.5, 14.0)] {
            for margin in [0.0, 0.5, 1.0, 1.5] {
                assert_eq!(page(w, h, margin).check(), Ok(()), "{w} × {h}, {margin}");
            }
        }
    }

    #[test]
    fn refuses_a_sheet_no_paper_is() {
        for bad in [
            page(0.0, 11.0, 0.0),
            page(-8.5, 11.0, 0.0),
            page(8.5, f64::NAN, 0.0),
            page(8.5, f64::INFINITY, 0.0),
            page(500.0, 11.0, 0.0),
            page(8.5, 11.0, -1.0),
            // Margins that meet in the middle leave nothing to print on.
            page(4.0, 11.0, 2.5),
        ] {
            let refused = bad.check().unwrap_err();
            assert_eq!(refused.kind, ErrorKind::InvalidInput, "{bad:?}");
        }
    }

    /// The guard is one per process, so the tests that take it take turns.
    static GUARD: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[test]
    fn one_export_at_a_time() {
        let _turn = GUARD.blocking_lock();
        let first = Printing::start().expect("the first starts");
        assert_eq!(
            Printing::start().err().map(|e| e.kind),
            Some(ErrorKind::Conflict)
        );
        drop(first);
        assert!(Printing::start().is_ok(), "free again once the first ends");
    }

    #[test]
    fn each_export_has_its_own_folder() {
        let cache = Path::new("/cache");
        let (first, second) = (export_dir(cache), export_dir(cache));
        assert_ne!(first, second);
        assert!(first.starts_with("/cache/pdf-export"));
    }

    /// A folder to export into, as `print_to_pdf` makes one.
    fn folder() -> (PathBuf, PathBuf) {
        let dir = export_dir(&std::env::temp_dir().join("erti-pdf-tests"));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("export.pdf");
        (file, dir)
    }

    /// Until `done`, polled: the task that finishes an export runs on its own.
    async fn eventually(done: impl Fn() -> bool) -> bool {
        for _ in 0..200 {
            if done() {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        false
    }

    #[tokio::test]
    async fn returns_what_the_platform_wrote_and_tidies_up() {
        let _turn = GUARD.lock().await;
        let (file, dir) = folder();
        let (done, finished) = oneshot::channel();
        std::fs::write(&file, b"%PDF-1.7 the manuscript").unwrap();
        done.send(Ok(())).unwrap();

        let pdf = collect(
            finished,
            file,
            dir.clone(),
            Printing::start().unwrap(),
            TIMEOUT,
        )
        .await
        .expect("the PDF comes back");

        assert_eq!(
            base64::engine::general_purpose::STANDARD
                .decode(pdf)
                .unwrap(),
            b"%PDF-1.7 the manuscript"
        );
        assert!(eventually(|| !dir.exists()).await, "its folder is removed");
        assert!(eventually(|| Printing::start().is_ok()).await);
    }

    #[tokio::test]
    async fn giving_up_leaves_the_export_running_until_the_platform_finishes() {
        let _turn = GUARD.lock().await;
        let (file, dir) = folder();
        let (done, finished) = oneshot::channel();

        let gave_up = collect(
            finished,
            file.clone(),
            dir.clone(),
            Printing::start().unwrap(),
            Duration::from_millis(20),
        )
        .await
        .unwrap_err();
        assert_eq!(gave_up.kind, ErrorKind::Internal);

        // Still printing: no second export on the webview, and the folder it
        // writes to is still there.
        assert_eq!(
            Printing::start().err().map(|e| e.kind),
            Some(ErrorKind::Conflict)
        );
        assert!(dir.exists());

        // The platform finishes late; then, and only then, it's all let go.
        std::fs::write(&file, b"%PDF-1.7 late").unwrap();
        done.send(Ok(())).unwrap();
        assert!(eventually(|| !dir.exists()).await, "its folder is removed");
        assert!(eventually(|| Printing::start().is_ok()).await);
    }
}
