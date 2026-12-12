//! 更新网络传输：reqwest(rustls) 实现，可替换的测试桩接口。

use std::future::Future;
use std::path::Path;
use std::pin::Pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use serde_json::Value;

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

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
        cancel: Arc<AtomicBool>,
        progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>>;
}

pub struct ReqwestTransport {
    client: reqwest::Client,
    user_agent: String,
}

impl ReqwestTransport {
    pub fn new(current_version: &str) -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .user_agent(format!("ItsukaComic/{current_version}"))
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
        cancel: Arc<AtomicBool>,
        progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>> {
        Box::pin(async move {
            let mut response = self
                .client
                .get(url)
                .header(reqwest::header::USER_AGENT, &self.user_agent)
                .send()
                .await
                .map_err(|_| DownloadError::new("更新文件下载失败"))?;
            let status = response.status();
            if !status.is_success() {
                return Err(DownloadError::status(
                    status.as_u16(),
                    if status.as_u16() == 404 {
                        "更新文件已失效，请重新检查更新"
                    } else {
                        "更新文件下载失败"
                    },
                ));
            }
            let total = response.content_length();
            let mut file =
                std::fs::File::create(part).map_err(|_| DownloadError::new("更新文件下载失败"))?;
            let mut received = 0u64;
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| DownloadError::new("更新文件下载失败"))?
            {
                if cancel.load(Ordering::Relaxed) {
                    return Err(DownloadError {
                        cancelled: true,
                        status: None,
                        message: "更新已取消".to_string(),
                    });
                }
                std::io::Write::write_all(&mut file, &chunk)
                    .map_err(|_| DownloadError::new("更新文件下载失败"))?;
                received += chunk.len() as u64;
                progress(received, total);
            }
            std::io::Write::flush(&mut file).map_err(|_| DownloadError::new("更新文件下载失败"))?;
            if cancel.load(Ordering::Relaxed) {
                return Err(DownloadError {
                    cancelled: true,
                    status: None,
                    message: "更新已取消".to_string(),
                });
            }
            Ok(())
        })
    }
}
