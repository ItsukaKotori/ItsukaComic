//! 更新网络传输：reqwest(rustls) 实现，可替换的测试桩接口。

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::Value;
use tokio::sync::Notify;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

#[derive(Clone, Default)]
pub struct CancelToken {
    inner: Arc<CancelInner>,
}

#[derive(Default)]
struct CancelInner {
    cancelled: AtomicBool,
    notify: Notify,
}

impl CancelToken {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.inner.cancelled.store(true, Ordering::Release);
        self.inner.notify.notify_waiters();
    }

    pub fn is_cancelled(&self) -> bool {
        self.inner.cancelled.load(Ordering::Acquire)
    }

    pub async fn cancelled(&self) {
        while !self.is_cancelled() {
            self.inner.notify.notified().await;
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DownloadError {
    pub cancelled: bool,
    pub status: Option<u16>,
    pub message: String,
}

impl DownloadError {
    pub fn new(message: impl Into<String>) -> Self {
        Self {
            cancelled: false,
            status: None,
            message: message.into(),
        }
    }

    pub fn status(status: u16, message: impl Into<String>) -> Self {
        Self {
            cancelled: false,
            status: Some(status),
            message: message.into(),
        }
    }
}

pub trait UpdateTransport: Send + Sync {
    fn fetch_json<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<Value, String>>;
    /// `Ok(None)` 表示 HTTP 404，用于触发一次 Release 刷新。
    fn fetch_text<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<Option<String>, String>>;
    fn download<'a>(
        &'a self,
        url: &'a str,
        part: &'a Path,
        cancel: CancelToken,
        progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>>;
}

fn cancelled_error() -> DownloadError {
    DownloadError {
        cancelled: true,
        status: None,
        message: "更新已取消".to_string(),
    }
}

pub struct ReqwestTransport {
    client: reqwest::Client,
    user_agent: String,
}

impl ReqwestTransport {
    pub fn new(current_version: &str) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .user_agent(format!("ItsukaComic/{current_version}"))
            .connect_timeout(std::time::Duration::from_secs(15))
            .read_timeout(std::time::Duration::from_secs(60))
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                if attempt.url().scheme() == "https" {
                    attempt.follow()
                } else {
                    attempt.error("refusing to follow a non-HTTPS redirect")
                }
            }))
            .build()
            .map_err(|_| "无法初始化更新网络请求".to_string())?;
        Ok(Self {
            client,
            user_agent: format!("ItsukaComic/{current_version}"),
        })
    }
}

impl UpdateTransport for ReqwestTransport {
    fn fetch_json<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<Value, String>> {
        Box::pin(async move {
            let response = self
                .client
                .get(url)
                .header(reqwest::header::ACCEPT, "application/vnd.github+json")
                .header(reqwest::header::USER_AGENT, &self.user_agent)
                .send()
                .await
                .map_err(|_| "无法连接 GitHub 检查更新".to_string())?;
            let status = response.status();
            if !status.is_success() {
                return Err(format!("GitHub 返回 HTTP {}", status.as_u16()));
            }
            response
                .json::<Value>()
                .await
                .map_err(|_| "GitHub 返回的数据无法解析".to_string())
        })
    }

    fn fetch_text<'a>(&'a self, url: &'a str) -> BoxFuture<'a, Result<Option<String>, String>> {
        Box::pin(async move {
            let response = self
                .client
                .get(url)
                .header(reqwest::header::USER_AGENT, &self.user_agent)
                .send()
                .await
                .map_err(|_| "更新文件下载失败".to_string())?;
            let status = response.status();
            if status.as_u16() == 404 {
                return Ok(None);
            }
            if !status.is_success() {
                return Err(format!("GitHub 返回 HTTP {}", status.as_u16()));
            }
            response
                .text()
                .await
                .map(Some)
                .map_err(|_| "更新文件校验信息无效".to_string())
        })
    }

    fn download<'a>(
        &'a self,
        url: &'a str,
        part: &'a Path,
        cancel: CancelToken,
        progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>> {
        Box::pin(async move {
            let request = self
                .client
                .get(url)
                .header(reqwest::header::USER_AGENT, &self.user_agent)
                .send();
            let mut response = tokio::select! {
                _ = cancel.cancelled() => return Err(cancelled_error()),
                response = request => response.map_err(|_| DownloadError::new("更新文件下载失败"))?,
            };
            let status = response.status();
            if !status.is_success() {
                let code = status.as_u16();
                let message = if code == 404 {
                    "更新文件已失效，请重新检查更新".to_string()
                } else {
                    format!("GitHub 返回 HTTP {code}")
                };
                return Err(DownloadError::status(code, message));
            }
            let total = response.content_length();
            let mut file =
                std::fs::File::create(part).map_err(|_| DownloadError::new("更新文件下载失败"))?;
            let mut received = 0u64;
            loop {
                let chunk = tokio::select! {
                    _ = cancel.cancelled() => return Err(cancelled_error()),
                    chunk = response.chunk() => chunk.map_err(|_| DownloadError::new("更新文件下载失败"))?,
                };
                let Some(chunk) = chunk else {
                    break;
                };
                if cancel.is_cancelled() {
                    return Err(cancelled_error());
                }
                std::io::Write::write_all(&mut file, &chunk)
                    .map_err(|_| DownloadError::new("更新文件下载失败"))?;
                received += chunk.len() as u64;
                progress(received, total);
            }
            std::io::Write::flush(&mut file).map_err(|_| DownloadError::new("更新文件下载失败"))?;
            if cancel.is_cancelled() {
                return Err(cancelled_error());
            }
            Ok(())
        })
    }
}
