use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom},
    path::{Component, Path, PathBuf},
};

// The packager appends a gzip-compressed tar followed by its length, SHA-256 and version tag.
const FOOTER_SIZE: u64 = 48;
const TAG: &[u8; 8] = b"PPPYBIN1";

pub fn python(executable: &Path, cache: &Path) -> io::Result<PathBuf> {
    let mut package = File::open(executable)?;
    let footer_start = package
        .metadata()?
        .len()
        .checked_sub(FOOTER_SIZE)
        .ok_or_else(missing_runtime)?;
    package.seek(SeekFrom::Start(footer_start))?;
    let mut footer = [0u8; FOOTER_SIZE as usize];
    package.read_exact(&mut footer)?;
    if &footer[40..] != TAG {
        return Err(missing_runtime());
    }
    let size = u64::from_le_bytes(footer[..8].try_into().expect("runtime size"));
    let start = footer_start.checked_sub(size).ok_or_else(missing_runtime)?;
    let digest = &footer[8..40];
    let id: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    let installed = cache.join(id);
    if runtime_present(&installed) {
        return Ok(installed.join("python.exe"));
    }

    package.seek(SeekFrom::Start(start))?;
    let mut hash = Sha256::new();
    let mut remainder = size;
    let mut block = [0; 64 * 1024];
    while remainder > 0 {
        let bytes = remainder.min(block.len() as u64) as usize;
        package.read_exact(&mut block[..bytes])?;
        hash.update(&block[..bytes]);
        remainder -= bytes as u64;
    }
    if &hash.finalize()[..] != digest {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "内置 Python 运行时校验失败",
        ));
    }
    fs::create_dir_all(cache)?;
    let staging = tempfile::Builder::new()
        .prefix("unpack-")
        .tempdir_in(cache)?;
    package.seek(SeekFrom::Start(start))?;
    let stream = GzDecoder::new(package.take(size));
    for file in tar::Archive::new(stream).entries()? {
        let mut file = file?;
        let relative = file.path()?.into_owned();
        if !file.header().entry_type().is_file()
            || relative.as_os_str().is_empty()
            || !relative
                .components()
                .all(|component| matches!(component, Component::Normal(_)))
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "内置运行时的文件路径无效",
            ));
        }
        let target = staging.path().join(relative);
        fs::create_dir_all(target.parent().expect("staged runtime path"))?;
        io::copy(&mut file, &mut File::create_new(target)?)?;
    }
    if !runtime_present(staging.path()) {
        return Err(missing_runtime());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(
            staging.path().join("python.exe"),
            fs::Permissions::from_mode(0o755),
        )?;
    }
    if !runtime_present(&installed) {
        if installed.is_dir() {
            fs::remove_dir_all(&installed)?;
        }
        if let Err(error) = fs::rename(staging.path(), &installed) {
            if !runtime_present(&installed) {
                return Err(error);
            }
        }
    }
    Ok(installed.join("python.exe"))
}

fn runtime_present(folder: &Path) -> bool {
    ["python.exe", "python312.dll", "python312.zip"]
        .iter()
        .all(|name| folder.join(name).is_file())
}

fn missing_runtime() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "找不到完整的内置 Python 运行时，请重新解压 Windows 程序包",
    )
}
