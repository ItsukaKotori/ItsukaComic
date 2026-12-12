//! 页面资源缓存:sha256 key、原子写入、同 key 并发共享一次生成。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use sha2::{Digest, Sha256};
use tokio::sync::OnceCell;

pub struct AssetCache {
    dir: PathBuf,
    in_flight: Mutex<HashMap<String, Arc<OnceCell<PathBuf>>>>,
    decode_gate: tokio::sync::Semaphore,
}

impl AssetCache {
    pub fn new(dir: PathBuf) -> Self {
        let _ = std::fs::create_dir_all(&dir);
        Self {
            dir,
            in_flight: Mutex::new(HashMap::new()),
            decode_gate: tokio::sync::Semaphore::new(4),
        }
    }

    pub async fn decode_permit(&self) -> tokio::sync::SemaphorePermit<'_> {
        self.decode_gate
            .acquire()
            .await
            .expect("asset cache semaphore closed")
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    fn key(key_parts: &[String]) -> String {
        let mut hasher = Sha256::new();
        hasher.update(key_parts.join("\0").as_bytes());
        format!("{:x}", hasher.finalize())
    }

    pub async fn cached_webp<F, Fut>(
        &self,
        key_parts: &[String],
        produce: F,
    ) -> Result<PathBuf, String>
    where
        F: FnOnce() -> Fut,
        Fut: std::future::Future<Output = Result<Vec<u8>, String>>,
    {
        let key = Self::key(key_parts);
        let target = self.dir.join(format!("{key}.webp"));
        if target.is_file() {
            if crate::images::image_size(&target).is_some() {
                return Ok(target);
            }
            let _ = std::fs::remove_file(&target);
        }

        let cell = {
            let mut in_flight = self
                .in_flight
                .lock()
                .map_err(|_| "asset cache poisoned".to_string())?;
            in_flight
                .entry(key.clone())
                .or_insert_with(|| Arc::new(OnceCell::new()))
                .clone()
        };

        let dir = self.dir.clone();
        let key_for_remove = key.clone();
        let result = cell
            .get_or_try_init(|| async move {
                if target.is_file() {
                    return Ok(target);
                }
                let data = produce().await?;
                tokio::fs::create_dir_all(&dir)
                    .await
                    .map_err(|error| error.to_string())?;
                let temp = dir.join(format!("{key}.{}.tmp", std::process::id()));
                tokio::fs::write(&temp, &data)
                    .await
                    .map_err(|error| error.to_string())?;
                tokio::fs::rename(&temp, &target)
                    .await
                    .map_err(|error| error.to_string())?;
                Ok(target)
            })
            .await
            .cloned();

        if let Ok(mut in_flight) = self.in_flight.lock()
            && in_flight
                .get(&key_for_remove)
                .is_some_and(|current| Arc::ptr_eq(current, &cell))
        {
            in_flight.remove(&key_for_remove);
        }
        result
    }
}
