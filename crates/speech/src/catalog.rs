//! Local speech recognition model catalog (`public/catalog/speech.json`).
//!
//! Embedded at compile time and refreshed periodically over HTTPS when online.
//! Models are hosted on public repositories (ModelScope, Hugging Face, hf-mirror)
//! and verified with SHA-256 before activation.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

pub const BUILTIN: &str = include_str!("../../../public/catalog/speech.json");

pub const CATALOG_URLS: &[&str] = &[
    "https://cdn.jsdelivr.net/gh/Wonvy/ShibaPix@main/public/catalog/speech.json",
    "https://raw.githubusercontent.com/Wonvy/ShibaPix/main/public/catalog/speech.json",
];

pub const SCHEMA: u32 = 1;
pub const ENGINE: u32 = 1;

pub const KINDS: &[&str] = &[
    "sense_voice",
    "whisper",
    "paraformer",
    "transducer",
    "nemo_ctc",
    "moonshine",
    "dolphin",
    "zipformer_ctc",
    "wenet_ctc",
    "fire_red_asr_ctc",
];

pub const TASK_ASR: &str = "asr";

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RemoteFile {
    pub name: String,
    #[serde(default)]
    pub role: String,
    pub size: u64,
    pub sha256: String,
    pub urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub alternates: Vec<Alternate>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Alternate {
    pub size: u64,
    pub sha256: String,
    pub urls: Vec<String>,
}

impl RemoteFile {
    pub fn sources(&self) -> Vec<(&str, u64, &str)> {
        let mut out: Vec<(&str, u64, &str)> = self
            .urls
            .iter()
            .map(|u| (u.as_str(), self.size, self.sha256.as_str()))
            .collect();
        for alt in &self.alternates {
            out.extend(
                alt.urls
                    .iter()
                    .map(|u| (u.as_str(), alt.size, alt.sha256.as_str())),
            );
        }
        out
    }

    pub fn accepts(&self, sha256: &str) -> bool {
        self.sha256.eq_ignore_ascii_case(sha256)
            || self
                .alternates
                .iter()
                .any(|a| a.sha256.eq_ignore_ascii_case(sha256))
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub kind: String,
    #[serde(default = "asr")]
    pub task: String,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default = "one")]
    pub engine: u32,
    #[serde(default)]
    pub recommended: Vec<String>,
    pub files: Vec<RemoteFile>,
    #[serde(default)]
    pub options: BTreeMap<String, String>,
    #[serde(default)]
    pub license: String,
    #[serde(default)]
    pub license_url: String,
    #[serde(default)]
    pub homepage: String,
    #[serde(default)]
    pub desc: BTreeMap<String, String>,
}

fn one() -> u32 {
    1
}

fn asr() -> String {
    TASK_ASR.to_string()
}

impl Model {
    pub fn size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }

    pub fn supported(&self) -> bool {
        self.task == TASK_ASR && self.engine <= ENGINE && KINDS.contains(&self.kind.as_str())
    }

    pub fn file(&self, role: &str) -> Option<&RemoteFile> {
        self.files.iter().find(|f| f.role == role)
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Catalog {
    pub schema: u32,
    #[serde(default)]
    pub updated: String,
    pub models: Vec<Model>,
}

pub fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && !id.starts_with('.')
        && id.bytes().all(|b| {
            b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'-' | b'.' | b'_')
        })
}

pub fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && !name.starts_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'.' | b'_'))
}

fn check_file(file: &RemoteFile) -> Result<(), String> {
    if !safe_file_name(&file.name) {
        return Err(format!("bad file name: {}", file.name));
    }
    let allowed = |u: &String| {
        u.starts_with("https://")
            || u.starts_with("http://127.0.0.1:")
            || u.starts_with("http://localhost:")
    };
    let groups = std::iter::once((&file.sha256, &file.urls))
        .chain(file.alternates.iter().map(|a| (&a.sha256, &a.urls)));
    for (sha256, urls) in groups {
        if sha256.len() != 64 || !sha256.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err(format!("{}: missing or bad sha256", file.name));
        }
        if urls.is_empty() || !urls.iter().all(allowed) {
            return Err(format!("{}: download addresses must be https", file.name));
        }
    }
    Ok(())
}

impl Catalog {
    pub fn parse(bytes: &[u8]) -> Result<Catalog, String> {
        let mut catalog: Catalog = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
        if catalog.schema != SCHEMA {
            return Err(format!("unknown catalog schema {}", catalog.schema));
        }
        catalog.models.retain(|m| {
            let mut names: Vec<&str> = m.files.iter().map(|f| f.name.as_str()).collect();
            names.sort_unstable();
            let unique = names.windows(2).all(|w| w[0] != w[1]);
            let ok = m.task == TASK_ASR
                && safe_id(&m.id)
                && !m.files.is_empty()
                && unique
                && m.files.iter().all(|f| check_file(f).is_ok());
            if !ok {
                tracing::warn!(model = %m.id, "ignoring invalid or non-ASR entry in speech catalog");
            }
            ok
        });
        let mut seen = std::collections::HashSet::new();
        catalog.models.retain(|m| seen.insert(m.id.clone()));
        Ok(catalog)
    }

    pub fn builtin() -> Catalog {
        Catalog::parse(BUILTIN.as_bytes()).expect("built-in speech catalog is valid")
    }

    pub fn get(&self, id: &str) -> Option<&Model> {
        self.models.iter().find(|m| m.id == id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_catalog_is_valid_and_loadable() {
        let raw: serde_json::Value = serde_json::from_str(BUILTIN).unwrap();
        let catalog = Catalog::builtin();
        assert_eq!(catalog.models.len(), raw["models"].as_array().unwrap().len());
        assert!(!catalog.models.is_empty());
        for m in &catalog.models {
            assert!(m.supported(), "{} is not loadable by this build", m.id);
            assert!(m.file("tokens").is_some(), "{} has no tokens file", m.id);
            for lang in ["zh", "en"] {
                assert!(m.desc.contains_key(lang), "{} has no {lang} description", m.id);
            }
        }
        for lang in ["zh", "en"] {
            assert!(catalog.models.iter().any(|m| m.recommended.iter().any(|l| l == lang)));
        }
    }
}
