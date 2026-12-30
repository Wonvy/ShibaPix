use chrono::Utc;
use hmac::{Hmac, Mac};
use reqwest::header::{AUTHORIZATION, CONTENT_TYPE, HeaderMap, HeaderValue};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::{Result, StorageError};

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct R2Config {
    /// e.g. https://<account_id>.r2.cloudflarestorage.com
    pub endpoint: String,
    pub bucket: String,
    #[serde(default = "default_region")]
    pub region: String,
    #[serde(default)]
    pub prefix: String,
    pub access_key_id: String,
    pub secret_access_key: String,
}

fn default_region() -> String {
    "auto".into()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct R2Object {
    pub key: String,
    pub size: i64,
    pub last_modified: String,
    pub etag: String,
}

pub struct R2Client {
    cfg: R2Config,
    http: reqwest::Client,
}

impl R2Client {
    pub fn new(cfg: R2Config) -> Result<Self> {
        if cfg.endpoint.trim().is_empty()
            || cfg.bucket.trim().is_empty()
            || cfg.access_key_id.trim().is_empty()
            || cfg.secret_access_key.trim().is_empty()
        {
            return Err(StorageError::InvalidConfig(
                "Endpoint, bucket, access key, and secret key are required for Cloudflare R2".into(),
            ));
        }
        let http = reqwest::Client::builder()
            .user_agent("ShibaPix/0.1")
            .build()?;
        Ok(Self { cfg, http })
    }

    pub fn from_json(val: &serde_json::Value) -> Result<Self> {
        let cfg: R2Config = serde_json::from_value(val.clone())
            .map_err(|e| StorageError::InvalidConfig(format!("Invalid R2 config: {e}")))?;
        Self::new(cfg)
    }

    fn base_endpoint(&self) -> String {
        self.cfg.endpoint.trim().trim_end_matches('/').to_string()
    }

    fn host_header(&self) -> Result<String> {
        let parsed = url::Url::parse(&self.base_endpoint())
            .map_err(|e| StorageError::InvalidConfig(format!("Invalid endpoint URL: {e}")))?;
        let host = parsed
            .host_str()
            .ok_or_else(|| StorageError::InvalidConfig("Endpoint missing host".into()))?;
        Ok(match parsed.port() {
            Some(p) => format!("{host}:{p}"),
            None => host.to_string(),
        })
    }

    fn sign_headers(
        &self,
        method: &str,
        canonical_uri: &str,
        canonical_query: &str,
        payload: &[u8],
        content_type: Option<&str>,
    ) -> Result<HeaderMap> {
        let now = Utc::now();
        let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
        let date_stamp = now.format("%Y%m%d").to_string();
        let region = if self.cfg.region.trim().is_empty() {
            "auto"
        } else {
            self.cfg.region.trim()
        };
        let host = self.host_header()?;
        let payload_hash = sha256_hex(payload);

        let canonical_headers = format!(
            "host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n"
        );
        let signed_headers = "host;x-amz-content-sha256;x-amz-date";

        let canonical_request = format!(
            "{method}\n{canonical_uri}\n{canonical_query}\n{canonical_headers}\n{signed_headers}\n{payload_hash}"
        );

        let scope = format!("{date_stamp}/{region}/s3/aws4_request");
        let string_to_sign = format!(
            "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
            sha256_hex(canonical_request.as_bytes())
        );

        let k_date = hmac_sha256(
            format!("AWS4{}", self.cfg.secret_access_key).as_bytes(),
            date_stamp.as_bytes(),
        );
        let k_region = hmac_sha256(&k_date, region.as_bytes());
        let k_service = hmac_sha256(&k_region, b"s3");
        let k_signing = hmac_sha256(&k_service, b"aws4_request");
        let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));

        let auth = format!(
            "AWS4-HMAC-SHA256 Credential={}/{scope}, SignedHeaders={signed_headers}, Signature={signature}",
            self.cfg.access_key_id
        );

        let mut headers = HeaderMap::new();
        headers.insert("x-amz-date", HeaderValue::from_str(&amz_date).unwrap());
        headers.insert(
            "x-amz-content-sha256",
            HeaderValue::from_str(&payload_hash).unwrap(),
        );
        headers.insert(AUTHORIZATION, HeaderValue::from_str(&auth).unwrap());
        if let Some(ct) = content_type {
            if let Ok(v) = HeaderValue::from_str(ct) {
                headers.insert(CONTENT_TYPE, v);
            }
        }
        Ok(headers)
    }

    pub async fn test_connection(&self) -> Result<String> {
        let uri = format!("/{}", encode_uri_segment(&self.cfg.bucket));
        let query = "list-type=2&max-keys=1";
        let headers = self.sign_headers("GET", &uri, query, &[], None)?;
        let url = format!("{}{uri}?{query}", self.base_endpoint());
        let resp = self.http.get(&url).headers(headers).send().await?;
        if resp.status().is_success() {
            Ok(format!("Connected to R2 bucket '{}'", self.cfg.bucket))
        } else {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            Err(StorageError::Remote(format!("R2 HTTP {status}: {text}")))
        }
    }

    pub async fn list_objects(&self, prefix: Option<&str>) -> Result<Vec<R2Object>> {
        let uri = format!("/{}", encode_uri_segment(&self.cfg.bucket));
        let eff_prefix = prefix.unwrap_or(self.cfg.prefix.as_str()).trim_start_matches('/');
        let query = if eff_prefix.is_empty() {
            "list-type=2&max-keys=1000".to_string()
        } else {
            format!(
                "list-type=2&max-keys=1000&prefix={}",
                encode_query_value(eff_prefix)
            )
        };
        let headers = self.sign_headers("GET", &uri, &query, &[], None)?;
        let url = format!("{}{uri}?{query}", self.base_endpoint());
        let resp = self.http.get(&url).headers(headers).send().await?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(StorageError::Remote(format!("R2 list failed ({status}): {text}")));
        }
        let xml = resp.text().await?;
        Ok(parse_list_objects_xml(&xml))
    }

    pub async fn put_object(&self, key: &str, data: Vec<u8>, content_type: &str) -> Result<()> {
        let full_key = self.prefixed_key(key);
        let uri = format!(
            "/{}/{}",
            encode_uri_segment(&self.cfg.bucket),
            encode_uri_path(&full_key)
        );
        let headers = self.sign_headers("PUT", &uri, "", &data, Some(content_type))?;
        let url = format!("{}{uri}", self.base_endpoint());
        let resp = self.http.put(&url).headers(headers).body(data).send().await?;
        if !resp.status().is_success() {
            let status = resp.status();
            let text = resp.text().await.unwrap_or_default();
            return Err(StorageError::Remote(format!("R2 upload failed ({status}): {text}")));
        }
        Ok(())
    }

    pub async fn get_object(&self, key: &str) -> Result<Vec<u8>> {
        let full_key = self.prefixed_key(key);
        let uri = format!(
            "/{}/{}",
            encode_uri_segment(&self.cfg.bucket),
            encode_uri_path(&full_key)
        );
        let headers = self.sign_headers("GET", &uri, "", &[], None)?;
        let url = format!("{}{uri}", self.base_endpoint());
        let resp = self.http.get(&url).headers(headers).send().await?;
        if !resp.status().is_success() {
            let status = resp.status();
            return Err(StorageError::Remote(format!("R2 download failed ({status})")));
        }
        Ok(resp.bytes().await?.to_vec())
    }

    pub async fn delete_object(&self, key: &str) -> Result<()> {
        let full_key = self.prefixed_key(key);
        let uri = format!(
            "/{}/{}",
            encode_uri_segment(&self.cfg.bucket),
            encode_uri_path(&full_key)
        );
        let headers = self.sign_headers("DELETE", &uri, "", &[], None)?;
        let url = format!("{}{uri}", self.base_endpoint());
        let resp = self.http.delete(&url).headers(headers).send().await?;
        if !resp.status().is_success() {
            let status = resp.status();
            return Err(StorageError::Remote(format!("R2 delete failed ({status})")));
        }
        Ok(())
    }

    pub fn prefixed_key(&self, key: &str) -> String {
        let clean_key = key.trim_start_matches('/');
        let clean_prefix = self.cfg.prefix.trim_matches('/');
        if clean_prefix.is_empty() {
            clean_key.to_string()
        } else if clean_key.starts_with(&format!("{clean_prefix}/")) {
            clean_key.to_string()
        } else {
            format!("{clean_prefix}/{clean_key}")
        }
    }
}

fn sha256_hex(data: &[u8]) -> String {
    let mut h = Sha256::new();
    h.update(data);
    hex::encode(h.finalize())
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts any key size");
    mac.update(data);
    mac.finalize().into_bytes().to_vec()
}

fn encode_uri_segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn encode_uri_path(path: &str) -> String {
    path.split('/')
        .map(encode_uri_segment)
        .collect::<Vec<_>>()
        .join("/")
}

fn encode_query_value(s: &str) -> String {
    encode_uri_segment(s)
}

fn extract_tag(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(
        block[start..end]
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\""),
    )
}

fn parse_list_objects_xml(xml: &str) -> Vec<R2Object> {
    let mut objects = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<Contents>") {
        let after = &rest[start + "<Contents>".len()..];
        let Some(end) = after.find("</Contents>") else {
            break;
        };
        let block = &after[..end];
        if let Some(key) = extract_tag(block, "Key") {
            let size = extract_tag(block, "Size")
                .and_then(|s| s.parse::<i64>().ok())
                .unwrap_or(0);
            let last_modified = extract_tag(block, "LastModified").unwrap_or_default();
            let etag = extract_tag(block, "ETag")
                .unwrap_or_default()
                .trim_matches('"')
                .to_string();
            objects.push(R2Object {
                key,
                size,
                last_modified,
                etag,
            });
        }
        rest = &after[end + "</Contents>".len()..];
    }
    objects
}
