//! Directory junctions without a child process: one skill adoption can need hundreds of them.
use std::{
    fs, io,
    os::windows::ffi::OsStrExt,
    path::{Path, PathBuf},
};
use windows::{
    Win32::{
        Foundation::{CloseHandle, GENERIC_WRITE},
        Storage::FileSystem::{
            CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING,
        },
        System::IO::DeviceIoControl,
    },
    core::PCWSTR,
};

const FSCTL_SET_REPARSE_POINT: u32 = 0x0009_00A4;
const IO_REPARSE_TAG_MOUNT_POINT: u32 = 0xA000_0003;
const MAX_REPARSE_BYTES: usize = 16 * 1024;

/// Creates `link` as a junction to the existing directory `target`. `link` must not exist. On
/// failure nothing is left behind, or the error names the empty folder that could not be removed.
pub fn create_junction(link: &Path, target: &Path) -> io::Result<()> {
    let buffer = reparse_buffer(target)?;
    fs::create_dir(link)?;
    set_reparse_point(link, &buffer).map_err(|error| match fs::remove_dir(link) {
        Ok(()) => error,
        Err(cleanup) => io::Error::new(
            error.kind(),
            format!(
                "{error}; an empty folder was left at {}: {cleanup}",
                link.display()
            ),
        ),
    })
}

fn reparse_buffer(target: &Path) -> io::Result<Vec<u8>> {
    let absolute: PathBuf = std::path::absolute(target)?;
    if !absolute.is_dir() {
        return Err(io::Error::new(
            io::ErrorKind::NotFound,
            "junction target is not a directory",
        ));
    }
    let text = absolute.as_os_str();
    // The print name is shown to people; the substitute name is what the file system follows.
    let verbatim: Vec<u16> = r"\\?\".encode_utf16().collect();
    let wide: Vec<u16> = text.encode_wide().collect();
    let print: Vec<u16> = wide
        .strip_prefix(verbatim.as_slice())
        .unwrap_or(&wide)
        .to_vec();
    let mut substitute: Vec<u16> = r"\??\".encode_utf16().collect();
    substitute.extend(&print);
    let substitute_bytes = substitute.len() * 2;
    let print_bytes = print.len() * 2;
    // Four USHORT offsets and lengths, then both names with their terminators.
    let data_length = 8 + substitute_bytes + 2 + print_bytes + 2;
    if data_length + 8 > MAX_REPARSE_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "junction target path is too long",
        ));
    }
    let short = |value: usize| u16::try_from(value).unwrap_or(u16::MAX).to_le_bytes();
    let mut buffer = Vec::with_capacity(8 + data_length);
    buffer.extend(IO_REPARSE_TAG_MOUNT_POINT.to_le_bytes());
    buffer.extend(short(data_length));
    buffer.extend(0_u16.to_le_bytes());
    buffer.extend(0_u16.to_le_bytes());
    buffer.extend(short(substitute_bytes));
    buffer.extend(short(substitute_bytes + 2));
    buffer.extend(short(print_bytes));
    for unit in substitute
        .iter()
        .chain(std::iter::once(&0_u16))
        .chain(print.iter())
    {
        buffer.extend(unit.to_le_bytes());
    }
    buffer.extend(0_u16.to_le_bytes());
    Ok(buffer)
}

fn set_reparse_point(link: &Path, buffer: &[u8]) -> io::Result<()> {
    let name: Vec<u16> = link.as_os_str().encode_wide().chain(Some(0)).collect();
    let handle = unsafe {
        CreateFileW(
            PCWSTR(name.as_ptr()),
            GENERIC_WRITE.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            None,
        )
    }
    .map_err(|error| io::Error::from_raw_os_error(win32_code(&error)))?;
    let mut returned = 0_u32;
    let result = unsafe {
        DeviceIoControl(
            handle,
            FSCTL_SET_REPARSE_POINT,
            Some(buffer.as_ptr().cast()),
            u32::try_from(buffer.len()).unwrap_or(u32::MAX),
            None,
            0,
            Some(&raw mut returned),
            None,
        )
    };
    let _ = unsafe { CloseHandle(handle) };
    result.map_err(|error| io::Error::from_raw_os_error(win32_code(&error)))
}

/// The Win32 code behind a `windows` error (HRESULT `0x8007xxxx` wraps it).
fn win32_code(error: &windows::core::Error) -> i32 {
    let code = error.code().0;
    if code.cast_unsigned() >> 16 == 0x8007 {
        code & 0xFFFF
    } else {
        code
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn junction_resolves_to_its_target_and_unlinks_without_touching_it() {
        let temp = tempfile::tempdir().unwrap();
        let target = temp.path().join("target dir");
        fs::create_dir_all(&target).unwrap();
        fs::write(target.join("a.txt"), "kept").unwrap();
        let link = temp.path().join("link");
        create_junction(&link, &target).unwrap();
        assert_eq!(fs::read_to_string(link.join("a.txt")).unwrap(), "kept");
        assert_eq!(
            fs::canonicalize(&link).unwrap(),
            fs::canonicalize(&target).unwrap()
        );
        assert!(create_junction(&link, &target).is_err());
        fs::remove_dir(&link).unwrap();
        assert!(!link.exists());
        assert_eq!(fs::read_to_string(target.join("a.txt")).unwrap(), "kept");
        assert!(create_junction(&temp.path().join("none"), &temp.path().join("missing")).is_err());
        assert!(!temp.path().join("none").exists());
    }
}
