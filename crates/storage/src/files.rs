//! Copying files so that nothing is ever replaced, and nothing half-written appears under its real name.

use std::fs::File;
use std::io::{Error, ErrorKind, Read, Result, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

/// Told the number of bytes that were just written; answers whether to go on.
pub type Progress<'a> = &'a (dyn Fn(u64) -> bool + Send + Sync);

const BLOCK: usize = 1024 * 1024;

/// Choosing a free name and moving a file there is done by one copy at a time.
static PLACING: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Placed {
    New(PathBuf),
    /// The same content is already there, under this or the next free name.
    Same(PathBuf),
}

impl Placed {
    pub fn path(&self) -> &Path {
        match self {
            Self::New(p) | Self::Same(p) => p,
        }
    }
}

struct RemoveOnDrop<'a>(&'a Path);

impl Drop for RemoveOnDrop<'_> {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(self.0);
    }
}

fn sha256_of(path: &Path) -> Result<String> {
    let (mut file, mut hash, mut block) = (File::open(path)?, Sha256::new(), vec![0; BLOCK]);
    loop {
        match file.read(&mut block)? {
            0 => return Ok(hex::encode(hash.finalize())),
            n => hash.update(&block[..n]),
        }
    }
}

pub fn is_same_file(path: &Path, size: u64, sha256: &str) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == size)
        && sha256_of(path).is_ok_and(|found| found == sha256)
}

/// Moves a complete file to its name, or the next free "name (2)", without ever replacing one.
pub fn place(dir: &Path, part: &Path, name: &str, size: u64, sha256: &str) -> Result<Placed> {
    let (stem, ext) = match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => (stem, format!(".{ext}")),
        _ => (name, String::new()),
    };
    let _one_at_a_time = PLACING.lock().unwrap_or_else(|e| e.into_inner());
    for n in 1..100_000 {
        let target = dir.join(if n == 1 { name.to_string() } else { format!("{stem} ({n}){ext}") });
        match std::fs::symlink_metadata(&target) {
            Err(e) if e.kind() == ErrorKind::NotFound => {
                std::fs::rename(part, &target)?;
                return Ok(Placed::New(target));
            }
            Err(e) => return Err(e),
            Ok(_) if is_same_file(&target, size, sha256) => return Ok(Placed::Same(target)),
            Ok(_) => {}
        }
    }
    Err(Error::other("no free file name"))
}

/// Copies `src` into `dir`, with its date. `None` if `progress` said to stop; then nothing is left behind.
/// `part` is the name the file has in `dir` until it is complete.
pub fn copy_into(src: &Path, dir: &Path, part: &str, name: &str, progress: Progress) -> Result<Option<Placed>> {
    let mut from = File::open(src)?;
    let modified = from.metadata()?.modified().ok();
    write_into(&mut from, modified, dir, part, name, progress)
}

pub fn write_into(
    from: &mut dyn Read,
    modified: Option<std::time::SystemTime>,
    dir: &Path,
    part: &str,
    name: &str,
    progress: Progress,
) -> Result<Option<Placed>> {
    std::fs::create_dir_all(dir)?;
    let part = dir.join(part);
    let mut to = File::create(&part)?;
    let _cleanup = RemoveOnDrop(&part);
    let (mut hash, mut size, mut block) = (Sha256::new(), 0, vec![0; BLOCK]);
    loop {
        let n = from.read(&mut block)?;
        if !progress(n as u64) {
            drop(to);
            return Ok(None);
        }
        if n == 0 {
            break;
        }
        to.write_all(&block[..n])?;
        hash.update(&block[..n]);
        size += n as u64;
    }
    if let Some(time) = modified {
        let _ = to.set_modified(time);
    }
    // The original may be deleted next, so the copy must really be on disk.
    to.sync_all()?;
    drop(to);
    place(dir, &part, name, size, &hex::encode(hash.finalize())).map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn never_replaces_and_leaves_nothing_when_stopped() {
        let dir = tempfile::tempdir().unwrap();
        let (a, b, out) = (dir.path().join("a.jpg"), dir.path().join("b.jpg"), dir.path().join("out"));
        std::fs::write(&a, vec![1u8; 3 * BLOCK]).unwrap();
        std::fs::write(&b, b"other").unwrap();
        let old = std::time::SystemTime::UNIX_EPOCH + std::time::Duration::from_secs(1_700_000_000);
        File::options().write(true).open(&a).unwrap().set_modified(old).unwrap();

        let copy = |src: &Path| copy_into(src, &out, ".part", "x.jpg", &|_| true).unwrap().unwrap();
        assert_eq!(copy(&a), Placed::New(out.join("x.jpg")));
        assert_eq!(out.join("x.jpg").metadata().unwrap().modified().unwrap(), old);
        assert_eq!(copy(&a), Placed::Same(out.join("x.jpg")));
        assert_eq!(copy(&b), Placed::New(out.join("x (2).jpg")));
        assert_eq!(copy(&b), Placed::Same(out.join("x (2).jpg")));

        let blocks = std::sync::atomic::AtomicUsize::new(0);
        let two = |_| blocks.fetch_add(1, std::sync::atomic::Ordering::SeqCst) < 2;
        assert_eq!(copy_into(&a, &out, ".part", "y.jpg", &two).unwrap(), None);
        let mut left: Vec<_> = std::fs::read_dir(&out).unwrap().map(|e| e.unwrap().file_name()).collect();
        left.sort();
        assert_eq!(left, ["x (2).jpg", "x.jpg"]);
    }
}
