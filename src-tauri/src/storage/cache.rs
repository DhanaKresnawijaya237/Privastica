use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};

use crate::contracts::{CachedDriveSummary, ScanMethod};

use super::arena::{DirectoryRows, MftLookup, ScanMeta, StorageIndex};
use super::{FileIdentity, drive_root};

const MAGIC: &[u8; 4] = b"PVST";
const FORMAT_VERSION: u8 = 1;
const MAX_STRING_BYTES: usize = 64 * 1024;
const MAX_BLOB_BYTES: usize = 1024 * 1024 * 1024;
const MAX_VEC_ELEMS: usize = 64 * 1024 * 1024;

pub(super) fn cache_path(dir: &Path, drive: &str) -> Result<PathBuf, String> {
    let normalized = drive_root(drive)?;
    let letter = normalized
        .as_bytes()
        .first()
        .copied()
        .ok_or("Invalid drive letter.")? as char;
    Ok(dir.join(format!("{letter}.bin")))
}

fn encode_method(method: &ScanMethod) -> u8 {
    match method {
        ScanMethod::Mft => 0,
        ScanMethod::Usn => 1,
        ScanMethod::Walk => 2,
    }
}

fn decode_method(tag: u8) -> Result<ScanMethod, String> {
    match tag {
        0 => Ok(ScanMethod::Mft),
        1 => Ok(ScanMethod::Usn),
        2 => Ok(ScanMethod::Walk),
        _ => Err(format!("Unknown scan method tag {tag} in storage cache.")),
    }
}

fn write_u8(w: &mut impl Write, v: u8) -> io::Result<()> {
    w.write_all(&[v])
}

fn write_u32(w: &mut impl Write, v: u32) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_u64(w: &mut impl Write, v: u64) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_u128(w: &mut impl Write, v: u128) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_i64(w: &mut impl Write, v: i64) -> io::Result<()> {
    w.write_all(&v.to_le_bytes())
}

fn write_str(w: &mut impl Write, s: &str) -> io::Result<()> {
    let bytes = s.as_bytes();
    write_u32(w, bytes.len() as u32)?;
    w.write_all(bytes)
}

fn write_opt_str(w: &mut impl Write, s: Option<&str>) -> io::Result<()> {
    match s {
        Some(value) => {
            write_u8(w, 1)?;
            write_str(w, value)
        }
        None => write_u8(w, 0),
    }
}

fn write_u16_slice(w: &mut impl Write, values: &[u16]) -> io::Result<()> {
    let mut buf = [0u8; 8192];
    for chunk in values.chunks(buf.len() / 2) {
        let mut pos = 0;
        for &v in chunk {
            buf[pos..pos + 2].copy_from_slice(&v.to_le_bytes());
            pos += 2;
        }
        w.write_all(&buf[..pos])?;
    }
    Ok(())
}

fn write_u32_slice(w: &mut impl Write, values: &[u32]) -> io::Result<()> {
    let mut buf = [0u8; 8192];
    for chunk in values.chunks(buf.len() / 4) {
        let mut pos = 0;
        for &v in chunk {
            buf[pos..pos + 4].copy_from_slice(&v.to_le_bytes());
            pos += 4;
        }
        w.write_all(&buf[..pos])?;
    }
    Ok(())
}

fn write_u64_slice(w: &mut impl Write, values: &[u64]) -> io::Result<()> {
    let mut buf = [0u8; 8192];
    for chunk in values.chunks(buf.len() / 8) {
        let mut pos = 0;
        for &v in chunk {
            buf[pos..pos + 8].copy_from_slice(&v.to_le_bytes());
            pos += 8;
        }
        w.write_all(&buf[..pos])?;
    }
    Ok(())
}

fn read_u8(r: &mut impl Read) -> Result<u8, String> {
    let mut buf = [0u8; 1];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf[0])
}

fn read_u32(r: &mut impl Read) -> Result<u32, String> {
    let mut buf = [0u8; 4];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(u32::from_le_bytes(buf))
}

fn read_u64(r: &mut impl Read) -> Result<u64, String> {
    let mut buf = [0u8; 8];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(u64::from_le_bytes(buf))
}

fn read_u128(r: &mut impl Read) -> Result<u128, String> {
    let mut buf = [0u8; 16];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(u128::from_le_bytes(buf))
}

fn read_i64(r: &mut impl Read) -> Result<i64, String> {
    let mut buf = [0u8; 8];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(i64::from_le_bytes(buf))
}

fn read_str(r: &mut impl Read) -> Result<String, String> {
    let len = read_u32(r)? as usize;
    if len > MAX_STRING_BYTES {
        return Err("String exceeds maximum length in storage cache.".into());
    }
    let mut buf = vec![0u8; len];
    r.read_exact(&mut buf).map_err(|e| e.to_string())?;
    String::from_utf8(buf).map_err(|e| e.to_string())
}

fn read_opt_str(r: &mut impl Read) -> Result<Option<String>, String> {
    match read_u8(r)? {
        0 => Ok(None),
        1 => read_str(r).map(Some),
        tag => Err(format!("Invalid optional string tag {tag} in storage cache.")),
    }
}

fn read_u8_vec(r: &mut impl Read, len: usize, max: usize) -> Result<Vec<u8>, String> {
    if len > max {
        return Err("Byte vector exceeds storage cache limit.".into());
    }
    let mut out = vec![0u8; len];
    r.read_exact(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

fn read_u16_vec(r: &mut impl Read, len: usize) -> Result<Vec<u16>, String> {
    if len > MAX_VEC_ELEMS {
        return Err("u16 vector exceeds storage cache limit.".into());
    }
    let mut out = Vec::with_capacity(len);
    let mut buf = [0u8; 8192];
    let mut remaining = len;
    while remaining > 0 {
        let count = remaining.min(buf.len() / 2);
        let bytes = count * 2;
        r.read_exact(&mut buf[..bytes]).map_err(|e| e.to_string())?;
        for chunk in buf[..bytes].chunks_exact(2) {
            out.push(u16::from_le_bytes([chunk[0], chunk[1]]));
        }
        remaining -= count;
    }
    Ok(out)
}

fn read_u32_vec(r: &mut impl Read, len: usize) -> Result<Vec<u32>, String> {
    if len > MAX_VEC_ELEMS {
        return Err("u32 vector exceeds storage cache limit.".into());
    }
    let mut out = Vec::with_capacity(len);
    let mut buf = [0u8; 8192];
    let mut remaining = len;
    while remaining > 0 {
        let count = remaining.min(buf.len() / 4);
        let bytes = count * 4;
        r.read_exact(&mut buf[..bytes]).map_err(|e| e.to_string())?;
        for chunk in buf[..bytes].chunks_exact(4) {
            out.push(u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]));
        }
        remaining -= count;
    }
    Ok(out)
}

fn read_u64_vec(r: &mut impl Read, len: usize) -> Result<Vec<u64>, String> {
    if len > MAX_VEC_ELEMS {
        return Err("u64 vector exceeds storage cache limit.".into());
    }
    let mut out = Vec::with_capacity(len);
    let mut buf = [0u8; 8192];
    let mut remaining = len;
    while remaining > 0 {
        let count = remaining.min(buf.len() / 8);
        let bytes = count * 8;
        r.read_exact(&mut buf[..bytes]).map_err(|e| e.to_string())?;
        for chunk in buf[..bytes].chunks_exact(8) {
            out.push(u64::from_le_bytes([
                chunk[0], chunk[1], chunk[2], chunk[3], chunk[4], chunk[5], chunk[6], chunk[7],
            ]));
        }
        remaining -= count;
    }
    Ok(out)
}

fn write_header(w: &mut impl Write, drive: &str, index: &StorageIndex) -> io::Result<()> {
    w.write_all(MAGIC)?;
    write_u8(w, FORMAT_VERSION)?;
    write_str(w, drive)?;
    write_u64(w, index.sizes.first().copied().unwrap_or(0))?;
    write_u64(w, index.meta.duration_ms)?;
    write_u8(w, encode_method(&index.meta.method))?;
    write_u64(w, index.meta.scanned_at_unix)?;
    write_opt_str(w, index.meta.fallback_reason.as_deref())?;
    Ok(())
}

fn parse_header(r: &mut impl Read) -> Result<CachedDriveSummary, String> {
    let mut magic = [0u8; 4];
    r.read_exact(&mut magic).map_err(|e| e.to_string())?;
    if &magic != MAGIC {
        return Err("Invalid storage cache magic header.".into());
    }
    let version = read_u8(r)?;
    if version != FORMAT_VERSION {
        return Err(format!(
            "Unsupported storage cache format version {version}."
        ));
    }
    let drive = drive_root(&read_str(r)?)?;
    let total_bytes = read_u64(r)?;
    let duration_ms = read_u64(r)?;
    let method = decode_method(read_u8(r)?)?;
    let scanned_at_unix = read_u64(r)?;
    let fallback_reason = read_opt_str(r)?;
    Ok(CachedDriveSummary {
        drive,
        root_id: 0,
        total_bytes,
        duration_ms,
        method,
        scanned_at_unix,
        fallback_reason,
    })
}

pub(super) fn save(dir: &Path, drive: &str, index: &StorageIndex) -> Result<(), String> {
    let target = cache_path(dir, drive)?;
    let normalized_drive = drive_root(drive)?;
    fs::create_dir_all(dir).map_err(|e| format!("Could not create storage cache dir: {e}"))?;

    let temp = target.with_extension(format!("{}.tmp", std::process::id()));
    let write_result = (|| -> io::Result<()> {
        let file = File::create(&temp)?;
        let mut w = BufWriter::with_capacity(64 * 1024, file);
        write_header(&mut w, &normalized_drive, index)?;

        write_u64(&mut w, index.identity.volume)?;
        write_u128(&mut w, index.identity.id)?;
        write_u64(&mut w, index.total_drive_bytes)?;

        write_u64(&mut w, index.names_blob.len() as u64)?;
        w.write_all(&index.names_blob)?;

        let node_count = index.parents.len() as u32;
        write_u32(&mut w, node_count)?;
        write_u32_slice(&mut w, &index.name_offset)?;
        write_u16_slice(&mut w, &index.name_len)?;
        write_u32_slice(&mut w, &index.parents)?;
        write_u64_slice(&mut w, &index.sizes)?;
        write_u32_slice(&mut w, &index.modified_unix)?;
        w.write_all(&index.flags_and_cat)?;

        write_u32(&mut w, index.file_counts.len() as u32)?;
        write_u32_slice(&mut w, &index.file_counts)?;

        write_u32(&mut w, index.directory_rows.bits.len() as u32)?;
        write_u64_slice(&mut w, &index.directory_rows.bits)?;
        write_u32_slice(&mut w, &index.directory_rows.prefix_counts)?;

        write_u32(&mut w, index.children_offset.len() as u32)?;
        write_u32_slice(&mut w, &index.children_offset)?;
        write_u32(&mut w, index.children_flat.len() as u32)?;
        write_u32_slice(&mut w, &index.children_flat)?;

        write_u32(&mut w, index.changed_rows.len() as u32)?;
        for (&node, children) in &index.changed_rows {
            write_u32(&mut w, node)?;
            write_u32(&mut w, children.len() as u32)?;
            write_u32_slice(&mut w, children)?;
        }

        if let Some(mft) = &index.mft {
            write_u8(&mut w, 1)?;
            write_u32(&mut w, mft.mft_to_node.len() as u32)?;
            write_u32_slice(&mut w, &mft.mft_to_node)?;
            write_u32(&mut w, mft.sequences.len() as u32)?;
            write_u16_slice(&mut w, &mft.sequences)?;
            #[cfg(windows)]
            if let Some(cursor) = mft.cursor {
                write_u8(&mut w, 1)?;
                write_u64(&mut w, cursor.journal_id)?;
                write_i64(&mut w, cursor.usn)?;
            } else {
                write_u8(&mut w, 0)?;
            }
            #[cfg(not(windows))]
            write_u8(&mut w, 0)?;
        } else {
            write_u8(&mut w, 0)?;
        }

        w.flush()?;
        w.into_inner().map_err(io::Error::other)?.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&temp);
        return Err(format!("Could not write storage cache {}: {err}", target.display()));
    }

    if let Err(err) = fs::rename(&temp, &target) {
        let _ = fs::remove_file(&temp);
        return Err(format!("Could not commit storage cache {}: {err}", target.display()));
    }
    Ok(())
}

pub(super) fn list_headers(dir: &Path) -> Vec<CachedDriveSummary> {
    let Ok(entries) = fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("bin") {
            continue;
        }
        let parsed = File::open(&path)
            .map_err(|e| e.to_string())
            .and_then(|file| {
                let mut reader = BufReader::with_capacity(4096, file);
                parse_header(&mut reader)
            });
        match parsed {
            Ok(summary) => out.push(summary),
            Err(err) => {
                eprintln!(
                    "Removing incompatible or corrupt storage cache {}: {err}",
                    path.display()
                );
                let _ = fs::remove_file(&path);
            }
        }
    }
    out.sort_by(|a, b| a.drive.cmp(&b.drive));
    out
}

pub(super) fn load(dir: &Path, drive: &str) -> Result<(CachedDriveSummary, StorageIndex), String> {
    let path = cache_path(dir, drive)?;
    if !path.is_file() {
        return Err("No saved scan cache for this drive.".into());
    }

    let parsed = (|| -> Result<(CachedDriveSummary, StorageIndex), String> {
        let file = File::open(&path).map_err(|e| e.to_string())?;
        let mut r = BufReader::with_capacity(64 * 1024, file);
        let mut summary = parse_header(&mut r)?;

        let identity = FileIdentity {
            volume: read_u64(&mut r)?,
            id: read_u128(&mut r)?,
        };
        let total_drive_bytes = read_u64(&mut r)?;

        let blob_len = read_u64(&mut r)? as usize;
        let names_blob = read_u8_vec(&mut r, blob_len, MAX_BLOB_BYTES)?;

        let node_count = read_u32(&mut r)? as usize;
        let name_offset = read_u32_vec(&mut r, node_count)?;
        let name_len = read_u16_vec(&mut r, node_count)?;
        let parents = read_u32_vec(&mut r, node_count)?;
        let sizes = read_u64_vec(&mut r, node_count)?;
        let modified_unix = read_u32_vec(&mut r, node_count)?;
        let flags_and_cat = read_u8_vec(&mut r, node_count, MAX_VEC_ELEMS)?;

        let dir_count = read_u32(&mut r)? as usize;
        let file_counts = read_u32_vec(&mut r, dir_count)?;

        let bit_words = read_u32(&mut r)? as usize;
        let bits = read_u64_vec(&mut r, bit_words)?;
        let prefix_counts = read_u32_vec(&mut r, bit_words)?;
        let directory_rows = DirectoryRows {
            bits,
            prefix_counts,
        };

        let offset_len = read_u32(&mut r)? as usize;
        let children_offset = read_u32_vec(&mut r, offset_len)?;
        let flat_len = read_u32(&mut r)? as usize;
        let children_flat = read_u32_vec(&mut r, flat_len)?;

        let changed_count = read_u32(&mut r)? as usize;
        if changed_count > MAX_VEC_ELEMS {
            return Err("changed_rows exceeds storage cache limit.".into());
        }
        let mut changed_rows = HashMap::with_capacity(changed_count);
        for _ in 0..changed_count {
            let node = read_u32(&mut r)?;
            let len = read_u32(&mut r)? as usize;
            let children = read_u32_vec(&mut r, len)?;
            changed_rows.insert(node, children);
        }

        let mft = match read_u8(&mut r)? {
            0 => None,
            1 => {
                let mft_len = read_u32(&mut r)? as usize;
                let mft_to_node = read_u32_vec(&mut r, mft_len)?;
                let seq_len = read_u32(&mut r)? as usize;
                let sequences = read_u16_vec(&mut r, seq_len)?;
                let cursor_tag = read_u8(&mut r)?;
                #[cfg(windows)]
                let cursor = match cursor_tag {
                    0 => None,
                    1 => Some(ntfs_reader::JournalPosition {
                        journal_id: read_u64(&mut r)?,
                        usn: read_i64(&mut r)?,
                    }),
                    tag => return Err(format!("Invalid MFT cursor tag {tag} in storage cache.")),
                };
                #[cfg(not(windows))]
                if cursor_tag == 1 {
                    let _ = read_u64(&mut r)?;
                    let _ = read_i64(&mut r)?;
                } else if cursor_tag != 0 {
                    return Err(format!("Invalid MFT cursor tag {cursor_tag} in storage cache."));
                }
                Some(MftLookup {
                    mft_to_node,
                    sequences,
                    #[cfg(windows)]
                    cursor,
                })
            }
            tag => return Err(format!("Invalid MFT presence tag {tag} in storage cache.")),
        };

        let mut trailing = [0u8; 1];
        if r.read(&mut trailing).map_err(|e| e.to_string())? != 0 {
            return Err("Unexpected trailing bytes in storage cache.".into());
        }

        let meta = ScanMeta {
            duration_ms: summary.duration_ms,
            method: summary.method.clone(),
            scanned_at_unix: summary.scanned_at_unix,
            fallback_reason: summary.fallback_reason.clone(),
        };
        let index = StorageIndex::from_parts(
            names_blob,
            name_offset,
            name_len,
            parents,
            sizes,
            file_counts,
            modified_unix,
            flags_and_cat,
            directory_rows,
            children_offset,
            children_flat,
            changed_rows,
            mft,
            total_drive_bytes,
            identity,
            meta,
        )?;
        summary.root_id = index.root_id;
        summary.total_bytes = index.sizes[0];
        Ok((summary, index))
    })();

    if let Err(err) = &parsed {
        eprintln!(
            "Removing incompatible or corrupt storage cache {}: {err}",
            path.display()
        );
        let _ = fs::remove_file(&path);
    }
    parsed
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::AtomicBool;

    use crate::contracts::FileCategory;

    fn temp_cache_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "privastica-cache-test-{tag}-{}",
            std::process::id()
        ));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn binary_storage_cache_round_trips_arena_summary_and_cursor() {
        let dir = temp_cache_dir("roundtrip");
        let mut index = StorageIndex::new(
            Path::new("C:\\"),
            500_000,
            FileIdentity {
                volume: 42,
                id: 99,
            },
        );
        let apps = index.add(0, "Program Files", true, 0, 1_700_000_000).unwrap();
        let game = index
            .add(apps, "game.pak", false, 120_000, 1_700_000_100)
            .unwrap();
        let docs = index
            .add(0, "report.pdf", false, 40_000, 1_700_000_200)
            .unwrap();
        index.finish(&AtomicBool::new(false)).unwrap();
        index.meta = ScanMeta {
            duration_ms: 812,
            method: ScanMethod::Mft,
            scanned_at_unix: 1_770_000_000,
            fallback_reason: None,
        };
        let mut mft = MftLookup::default();
        mft.insert(apps, 10 | (1u64 << 48));
        mft.insert(game, 11 | (2u64 << 48));
        #[cfg(windows)]
        {
            mft.cursor = Some(ntfs_reader::JournalPosition {
                journal_id: 123_456,
                usn: 987_654,
            });
        }
        index.mft = Some(mft);

        save(&dir, "C:\\", &index).unwrap();

        let headers = list_headers(&dir);
        assert_eq!(headers.len(), 1);
        assert_eq!(headers[0].drive, "C:\\");
        assert_eq!(headers[0].total_bytes, 160_000);
        assert_eq!(headers[0].duration_ms, 812);
        assert_eq!(headers[0].method, ScanMethod::Mft);
        assert_eq!(headers[0].scanned_at_unix, 1_770_000_000);

        let (summary, loaded) = load(&dir, "c:").unwrap();
        assert_eq!(summary.root_id, loaded.root_id);
        assert_eq!(summary.total_bytes, 160_000);
        assert_eq!(loaded.total_drive_bytes, 500_000);
        assert_eq!(loaded.identity, FileIdentity { volume: 42, id: 99 });
        assert_eq!(loaded.sizes[0], 160_000);
        assert_eq!(loaded.file_count(0), 2);
        assert_eq!(loaded.name(apps), "Program Files");
        assert_eq!(loaded.name(game), "game.pak");
        assert_eq!(loaded.name(docs), "report.pdf");
        assert_eq!(loaded.category(docs), FileCategory::Documents);
        #[cfg(windows)]
        {
            let cursor = loaded.mft.as_ref().unwrap().cursor.unwrap();
            assert_eq!(cursor.journal_id, 123_456);
            assert_eq!(cursor.usn, 987_654);
        }

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn corrupt_or_incompatible_cache_files_are_safely_ignored_and_removed() {
        let dir = temp_cache_dir("corrupt");
        fs::create_dir_all(&dir).unwrap();

        // Wrong magic header
        let bad_magic = dir.join("C.bin");
        fs::write(&bad_magic, b"NOPE\x01garbage").unwrap();
        assert!(list_headers(&dir).is_empty());
        assert!(!bad_magic.exists());

        // Incompatible format version
        let bad_version = dir.join("D.bin");
        fs::write(&bad_version, b"PVST\x63truncated").unwrap();
        assert!(load(&dir, "D:\\").is_err());
        assert!(!bad_version.exists());

        // Valid header, truncated body
        let truncated = dir.join("E.bin");
        let mut index = StorageIndex::new(Path::new("E:\\"), 1000, FileIdentity { volume: 1, id: 1 });
        index.finish(&AtomicBool::new(false)).unwrap();
        save(&dir, "E:\\", &index).unwrap();
        let bytes = fs::read(&truncated).unwrap();
        fs::write(&truncated, &bytes[..bytes.len() / 2]).unwrap();
        assert!(load(&dir, "E:\\").is_err());
        assert!(!truncated.exists());

        let _ = fs::remove_dir_all(&dir);
    }
}
