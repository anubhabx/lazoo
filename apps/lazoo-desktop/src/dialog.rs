//! The native folder picker. Nothing is read or opened here: the chosen path goes back to the UI,
//! and the daemon validates it like a typed one.
use std::path::PathBuf;

use windows::{
    Win32::{
        Foundation::{ERROR_CANCELLED, HWND},
        System::Com::{
            CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, CoCreateInstance, CoInitializeEx,
            CoTaskMemFree, CoUninitialize,
        },
        UI::Shell::{
            FOS_FORCEFILESYSTEM, FOS_PATHMUSTEXIST, FOS_PICKFOLDERS, FileOpenDialog,
            IFileOpenDialog, IShellItem, SHCreateItemFromParsingName, SIGDN_FILESYSPATH,
        },
    },
    core::{HRESULT, HSTRING},
};

use crate::client::DesktopFailure;

/// Shows the Windows folder picker over the main window. `None` means the user cancelled.
#[tauri::command]
pub async fn pick_folder(
    window: tauri::WebviewWindow,
    title: String,
    start: Option<String>,
) -> Result<Option<String>, DesktopFailure> {
    let failure = || {
        DesktopFailure::new(
            "LZ-DESKTOP-FOLDER-PICKER",
            "Windows could not open the folder picker. Type the path instead.",
        )
    };
    // A window handle is an identifier, not memory, so it may cross to the dialog's thread.
    let owner = window.hwnd().map_err(|_| failure())?.0 as isize;
    let (reply, answer) = tokio::sync::oneshot::channel();
    // The dialog runs its own message loop and needs a single-threaded COM apartment.
    std::thread::spawn(move || {
        let _ = reply.send(show(owner, &title, start.map(PathBuf::from)));
    });
    answer.await.map_err(|_| failure())?.map_err(|_| failure())
}

fn show(
    owner: isize,
    title: &str,
    start: Option<PathBuf>,
) -> windows::core::Result<Option<String>> {
    // SAFETY: COM is initialised on this fresh thread before use and uninitialised after every
    // interface is dropped; the returned string is copied before it is freed.
    unsafe {
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?;
        let chosen = pick(owner, title, start);
        CoUninitialize();
        chosen
    }
}

unsafe fn pick(
    owner: isize,
    title: &str,
    start: Option<PathBuf>,
) -> windows::core::Result<Option<String>> {
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER)?;
        dialog.SetOptions(
            dialog.GetOptions()? | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST,
        )?;
        dialog.SetTitle(&HSTRING::from(title))?;
        if let Some(start) = start.filter(|path| path.is_dir())
            && let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(
                &HSTRING::from(start.as_path()),
                None,
            )
        {
            dialog.SetFolder(&folder)?;
        }
        match dialog.Show(Some(HWND(owner as *mut _))) {
            Err(error) if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) => {
                return Ok(None);
            }
            shown => shown?,
        }
        let path = dialog.GetResult()?.GetDisplayName(SIGDN_FILESYSPATH)?;
        let text = path.to_string();
        CoTaskMemFree(Some(path.0.cast()));
        Ok(Some(text?))
    }
}
