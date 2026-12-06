export interface StartupErrorPageData {
  message: string
  dataDir: string
}

/** 转义 HTML 特殊字符:错误信息和路径都来自外部,拼进页面前必须转义 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * 启动失败的错误页:自包含(只有内联样式,无脚本,不请求外部资源),
 * 渲染层 bundle 坏掉时也能正常显示。
 */
export function renderStartupErrorPage(data: StartupErrorPageData): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>ItsukaComic</title>
<style>
  :root { color-scheme: light; }
  html, body { height: 100%; margin: 0; }
  body {
    display: flex; flex-direction: column; box-sizing: border-box;
    overflow-y: auto;
    padding: 44px 40px 28px 96px;
    background: #F5EEE2; color: #211C17;
    font: 13px/1.7 "PingFang SC", "Hiragino Sans GB", "Helvetica Neue", Arial, sans-serif;
    -webkit-font-smoothing: antialiased; user-select: none;
  }
  .kicker { font: 8.5px/1 "SF Mono", Menlo, monospace; letter-spacing: .2em; color: #6F6558; }
  h1 {
    margin: 10px 0 0;
    font: 600 26px/1.2 "Songti SC", "STSong", "Noto Serif SC", "Source Han Serif SC", Baskerville, serif;
    letter-spacing: .05em;
  }
  p { margin: 14px 0 0; color: #3C342B; }
  pre {
    margin: 14px 0 0; padding: 12px 14px;
    max-height: 180px; overflow-y: auto;
    border: 1px solid rgba(33, 28, 23, 0.14); border-radius: 4px; background: #FAF5EC;
    white-space: pre-wrap; word-break: break-all; user-select: text;
    font: 12px/1.7 "SF Mono", Menlo, monospace; color: #211C17;
  }
  .dir { margin: 10px 0 0; font-size: 11.5px; color: #6F6558; user-select: text; word-break: break-all; }
  /* 内容把窗口撑高时按钮吸底,长错误信息下「退出」仍点得到 */
  .actions {
    position: sticky; bottom: 0;
    display: flex; justify-content: flex-end; gap: 10px; margin-top: auto; padding-top: 24px;
    background: #F5EEE2;
  }
  a {
    display: inline-flex; align-items: center; height: 36px; padding: 0 18px;
    border-radius: 4px; text-decoration: none; font-size: 12.5px; font-weight: 500;
  }
  a:focus-visible { outline: 2px solid #9F4F48; outline-offset: 2px; }
  .ghost { border: 1px solid rgba(33, 28, 23, 0.26); color: #3C342B; }
  .ghost:hover { background: rgba(33, 28, 23, 0.05); color: #211C17; }
  .primary { background: #9F4F48; color: #FAF5EC; }
  .primary:hover { background: #873F39; }
</style>
</head>
<body>
  <div class="kicker">ITSUKACOMIC</div>
  <h1>无法启动</h1>
  <p>应用在启动时遇到了问题，需要退出。下面的信息可以帮助定位原因。</p>
  <pre>${escapeHtml(data.message)}</pre>
  <div class="dir">数据目录：${escapeHtml(data.dataDir)}</div>
  <div class="actions">
    <a class="ghost" href="itsuka-error://open-data-dir">打开数据目录</a>
    <a class="primary" href="itsuka-error://quit">退出</a>
  </div>
</body>
</html>
`
}
