// Gmail REST API 客户端（纯 HTTPS 443）：
// 当 Gmail 账号使用 OAuth2 登录时，通过 https://gmail.googleapis.com/gmail/v1/users/me/...
// 完成连通性测试、收件箱/已发送同步、正文与附件按需拉取、已读标记同步及发件，
// 彻底绕开代理节点或防火墙对 IMAP 993 / SMTP 465 邮件端口的封禁。

use crate::mail::imap_client::{
    format_local_timestamp, normalize_whitespace, parse_attachments, parse_body, truncate_chars,
    FetchedBody, FetchedMessage, SNIPPET_MAX_CHARS,
};
use crate::mail::oauth_gmail::{build_google_http_client, build_google_http_client_with_timeout};
use crate::storage::mail_db::MailAttachmentData;
use base64::engine::general_purpose::{URL_SAFE, URL_SAFE_NO_PAD};
use base64::Engine;
use mail_parser::MessageParser;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Gmail REST API 主机名（用于代理探测）
const GMAIL_API_HOST: &str = "gmail.googleapis.com";
/// Gmail REST API v1 根地址
const GMAIL_API_BASE: &str = "https://gmail.googleapis.com/gmail/v1/users/me";
/// Gmail REST API 发件媒体上传地址（直接上传 RFC 5322 原始字节，规避 JSON base64 膨胀与 5MB 限制）
const GMAIL_UPLOAD_SEND_URL: &str =
    "https://www.googleapis.com/upload/gmail/v1/users/me/messages/send?uploadType=media";
/// 大报文传输超时（发件与原始报文/附件拉取）
const LARGE_TRANSFER_TIMEOUT_SECS: u64 = 90;
/// 元数据并发拉取固定 worker 数（控制连接与代理压力）
const METADATA_FETCH_CONCURRENCY: usize = 6;
/// 单封 metadata 遇到 429 / 5xx / 临时网络错时的指数退避重试间隔（毫秒）
const METADATA_RETRY_DELAYS_MS: [u64; 2] = [300, 900];
/// 缺失主题占位
const EMPTY_SUBJECT: &str = "(无主题)";

/// Gmail API 结构化错误分类（对齐前端 MailCommandError 的 kind 语义）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GmailApiErrorKind {
    /// 401/403 授权过期、范围不足或未启用 Gmail API
    Auth,
    /// OAuth 客户端配置缺失（如未配置 Client ID）
    Config,
    /// 413 邮件或附件超出服务端大小限制
    TooLarge,
    /// 429/5xx 限流或服务端临时故障（可重试）
    ServerTemp,
    /// 其他 4xx 请求错误（不可重试）
    ServerPermanent,
    /// 网络连接或超时故障（可重试）
    Network,
}

/// Gmail API 结构化错误
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GmailApiError {
    pub kind: GmailApiErrorKind,
    pub status: Option<u16>,
    pub message: String,
    pub retryable: bool,
}

impl GmailApiError {
    /// 是否为 HTTP 401（用于上层触发 Access Token 缓存失效并强制刷新重试）
    pub fn is_unauthorized(&self) -> bool {
        self.status == Some(401)
    }

    /// 是否为 HTTP 404（单封邮件在拉取间隙已被删除）
    pub fn is_not_found(&self) -> bool {
        self.status == Some(404)
    }

    /// 映射为前后端约定的错误类型字符串
    pub fn kind_str(&self) -> &'static str {
        match self.kind {
            GmailApiErrorKind::Auth => "auth",
            GmailApiErrorKind::Config => "config",
            GmailApiErrorKind::TooLarge => "tooLarge",
            GmailApiErrorKind::ServerTemp => "serverTemp",
            GmailApiErrorKind::ServerPermanent => "serverPermanent",
            GmailApiErrorKind::Network => "network",
        }
    }

    fn network(message: impl Into<String>) -> Self {
        Self {
            kind: GmailApiErrorKind::Network,
            status: None,
            message: message.into(),
            retryable: true,
        }
    }

    fn permanent(message: impl Into<String>) -> Self {
        Self {
            kind: GmailApiErrorKind::ServerPermanent,
            status: None,
            message: message.into(),
            retryable: false,
        }
    }
}

impl std::fmt::Display for GmailApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

/// Gmail API 同步记录（复用邮件头结构并携带远端字符串 Message ID）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GmailMessageRecord {
    pub header: FetchedMessage,
    pub remote_id: String,
}

/// Gmail 文件夹拉取结果：区分完整快照与部分拉取失败，防止上层误删本地其余缓存
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GmailFetchResult {
    pub records: Vec<GmailMessageRecord>,
    /// 本次拉取是否为完整快照（仅出现单封 404 删除仍视为完整；出现限流/网络/5xx 漏拉则为 false）
    pub complete: bool,
    /// 首个非 404 失败说明（供上层保留告警提示）
    pub first_error: Option<String>,
}

/// 将任意长度 Gmail Message ID 映射为稳定的非零 u32 本地缓存主键（FNV-1a）
pub fn stable_gmail_uid(message_id: &str) -> u32 {
    let mut hash: u32 = 0x811c_9dc5;
    for byte in message_id.as_bytes() {
        hash ^= u32::from(*byte);
        hash = hash.wrapping_mul(0x0100_0193);
    }
    if hash == 0 {
        1
    } else {
        hash
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LabelResponse {
    messages_total: Option<u64>,
    messages_unread: Option<u64>,
}

#[derive(Deserialize)]
struct MessageListResponse {
    #[serde(default)]
    messages: Vec<MessageRef>,
}

#[derive(Deserialize)]
struct MessageRef {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MessageMetadataResponse {
    id: String,
    #[serde(default)]
    label_ids: Vec<String>,
    #[serde(default)]
    snippet: String,
    #[serde(default)]
    internal_date: Option<String>,
    payload: Option<MetadataPayload>,
}

#[derive(Deserialize)]
struct MetadataPayload {
    #[serde(default)]
    headers: Vec<HeaderEntry>,
}

#[derive(Deserialize)]
struct HeaderEntry {
    name: String,
    value: String,
}

#[derive(Deserialize)]
struct RawMessageResponse {
    raw: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ModifyLabelsRequest {
    #[serde(skip_serializing_if = "Vec::is_empty")]
    add_label_ids: Vec<&'static str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    remove_label_ids: Vec<&'static str>,
}

#[derive(Deserialize)]
struct SendMessageResponse {
    #[serde(default)]
    id: String,
}

#[derive(Deserialize)]
struct GoogleApiErrorEnvelope {
    error: Option<GoogleApiErrorBody>,
}

#[derive(Deserialize)]
struct GoogleApiErrorBody {
    message: Option<String>,
}

/// 将 HTTP 状态码与响应体分类为结构化 `GmailApiError`
fn classify_http_error(context: &str, status: u16, body: &str) -> GmailApiError {
    let message = format_google_api_error(context, status, body);
    let (kind, retryable) = match status {
        401 | 403 => (GmailApiErrorKind::Auth, false),
        413 => (GmailApiErrorKind::TooLarge, false),
        429 | 500..=599 => (GmailApiErrorKind::ServerTemp, true),
        400..=499 => (GmailApiErrorKind::ServerPermanent, false),
        _ => (GmailApiErrorKind::ServerTemp, true),
    };
    GmailApiError {
        kind,
        status: Some(status),
        message,
        retryable,
    }
}

/// 校验并对 Gmail `message_id` 做路径段安全编码，阻断路径穿越与查询串注入
fn encode_message_id_segment(message_id: &str) -> Result<String, GmailApiError> {
    let trimmed = message_id.trim();
    if trimmed.is_empty() || trimmed == "." || trimmed == ".." {
        return Err(GmailApiError::permanent("Gmail 邮件 ID 非法或为空"));
    }
    if trimmed
        .bytes()
        .any(|b| b.is_ascii_control() || b == b'/' || b == b'\\')
    {
        return Err(GmailApiError::permanent("Gmail 邮件 ID 包含非法路径字符"));
    }
    let mut encoded = String::with_capacity(trimmed.len());
    for byte in trimmed.bytes() {
        let ch = byte as char;
        if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | '~') {
            encoded.push(ch);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    Ok(encoded)
}

/// 回退解析 RFC 5322 `Date` 邮件头为 Unix 秒级时间戳（仅在 `internalDate` 缺失时使用）
fn parse_date_header_fallback(raw_date: &str) -> Option<i64> {
    let trimmed = raw_date.trim();
    if trimmed.is_empty() {
        return None;
    }
    let synthetic = format!("Date: {trimmed}\r\n\r\n");
    MessageParser::new()
        .parse(synthetic.as_bytes())
        .and_then(|msg| {
            msg.date()
                .filter(|dt| dt.is_valid())
                .map(|dt| dt.to_timestamp())
        })
}

/// 解码 Gmail API 返回的错误响应并附带可执行中文排查提示
fn format_google_api_error(context: &str, status: u16, body: &str) -> String {
    let detail = serde_json::from_str::<GoogleApiErrorEnvelope>(body)
        .ok()
        .and_then(|env| env.error)
        .and_then(|err| err.message)
        .map(|msg| msg.trim().to_string())
        .filter(|msg| !msg.is_empty());

    let lowered = detail.as_deref().unwrap_or(body).to_ascii_lowercase();
    let hint = if status == 401 {
        Some("OAuth2 授权已过期或失效，请重新点击「Gmail 授权」")
    } else if status == 403
        && (lowered.contains("gmail api has not been used")
            || lowered.contains("accessnotconfigured")
            || lowered.contains("is disabled"))
    {
        Some("请在 Google Cloud Console 中启用「Gmail API」后稍等片刻再试")
    } else if status == 403 && lowered.contains("insufficient") {
        Some("授权范围不足，请重新点击「Gmail 授权」并勾选 Gmail 访问权限")
    } else {
        None
    };

    let base = match detail {
        Some(msg) => format!("{context}（HTTP {status}）: {msg}"),
        None => format!("{context}（HTTP {status}）"),
    };
    match hint {
        Some(tip) => format!("{base}｜提示：{tip}"),
        None => base,
    }
}

/// 解码 Gmail API 的 base64url `raw` 字段（兼容有无 `=` 填充）
pub(crate) fn decode_gmail_raw(raw: &str) -> Result<Vec<u8>, String> {
    let compact: String = raw.split_whitespace().collect();
    URL_SAFE_NO_PAD
        .decode(compact.trim_end_matches('='))
        .or_else(|_| URL_SAFE.decode(&compact))
        .map_err(|err| format!("解码 Gmail 原始邮件内容失败: {err}"))
}

/// 反转义 Gmail API `snippet` 中常见的 HTML 实体（如 `&#39;`、`&quot;`、`&amp;`）
pub(crate) fn unescape_gmail_snippet(input: &str) -> String {
    if !input.contains('&') {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let replacement = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                "nbsp" => Some(' '),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16)
                        .ok()
                        .and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => {
                    entity[1..].parse::<u32>().ok().and_then(char::from_u32)
                }
                _ => None,
            };
            if let Some(ch) = replacement {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

/// 将 Gmail API 元数据 JSON 转换为统一列表记录
fn parse_metadata_record(meta: MessageMetadataResponse) -> GmailMessageRecord {
    let mut headers: HashMap<String, String> = HashMap::new();
    if let Some(payload) = meta.payload {
        for entry in payload.headers {
            let key = entry.name.trim().to_ascii_lowercase();
            headers.entry(key).or_insert(entry.value);
        }
    }

    let subject = headers
        .get("subject")
        .map(|s| normalize_whitespace(s))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| EMPTY_SUBJECT.to_string());
    let sender = headers
        .get("from")
        .map(|s| normalize_whitespace(s))
        .unwrap_or_default();
    let recipients = headers
        .get("to")
        .map(|s| normalize_whitespace(s))
        .unwrap_or_default();
    let cc = headers
        .get("cc")
        .map(|s| normalize_whitespace(s))
        .unwrap_or_default();
    let message_id = headers
        .get("message-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let date_ts = meta
        .internal_date
        .as_deref()
        .and_then(|ms| ms.trim().parse::<i64>().ok())
        .map(|ms| ms / 1000)
        .or_else(|| {
            headers
                .get("date")
                .and_then(|raw| parse_date_header_fallback(raw))
        })
        .unwrap_or(now);
    let date_display = format_local_timestamp(date_ts);

    let snippet = truncate_chars(
        &normalize_whitespace(&unescape_gmail_snippet(&meta.snippet)),
        SNIPPET_MAX_CHARS,
    );
    let seen = !meta
        .label_ids
        .iter()
        .any(|label| label.eq_ignore_ascii_case("UNREAD"));

    let uid = stable_gmail_uid(&meta.id);
    GmailMessageRecord {
        header: FetchedMessage {
            uid,
            message_id,
            subject,
            sender,
            recipients,
            cc,
            snippet,
            date_ts,
            date_display,
            seen,
        },
        remote_id: meta.id,
    }
}

/* ==================== 公开业务操作 ==================== */

/// 诊断 Gmail API (HTTPS 443) 连通性与授权：读取收件箱统计
pub fn test_connection(access_token: &str) -> Result<String, GmailApiError> {
    let client = build_google_http_client(GMAIL_API_HOST).map_err(GmailApiError::network)?;
    let url = format!("{GMAIL_API_BASE}/labels/INBOX");
    let response = client
        .get(&url)
        .bearer_auth(access_token)
        .send()
        .map_err(|err| GmailApiError::network(format!("连接 Gmail API (HTTPS 443) 失败: {err}")))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .map_err(|err| GmailApiError::network(format!("读取 Gmail API 响应失败: {err}")))?;
    if !(200..300).contains(&status) {
        return Err(classify_http_error("Gmail API 连接失败", status, &text));
    }
    let label: LabelResponse = serde_json::from_str(&text)
        .map_err(|err| GmailApiError::permanent(format!("解析 Gmail 收件箱信息失败: {err}")))?;
    let total = label.messages_total.unwrap_or(0);
    let unread = label.messages_unread.unwrap_or(0);
    Ok(format!(
        "Gmail API (HTTPS 443) 连接正常，收件箱共 {total} 封（未读 {unread} 封）"
    ))
}

/// 拉取指定文件夹（`inbox` / `sent`）最近 `limit` 封邮件头（纯 HTTPS 443，固定 worker 池并发拉取 metadata）
pub fn fetch_recent_in_folder(
    access_token: &str,
    folder: &str,
    limit: u32,
) -> Result<GmailFetchResult, GmailApiError> {
    let client = build_google_http_client(GMAIL_API_HOST).map_err(GmailApiError::network)?;
    let label_id = if folder.trim().eq_ignore_ascii_case("sent") {
        "SENT"
    } else {
        "INBOX"
    };
    let capped = limit.clamp(1, 50);
    let list_url = format!("{GMAIL_API_BASE}/messages?labelIds={label_id}&maxResults={capped}");
    let list_resp = client
        .get(&list_url)
        .bearer_auth(access_token)
        .send()
        .map_err(|err| GmailApiError::network(format!("拉取 Gmail 邮件列表失败: {err}")))?;
    let status = list_resp.status().as_u16();
    let list_text = list_resp
        .text()
        .map_err(|err| GmailApiError::network(format!("读取 Gmail 列表响应失败: {err}")))?;
    if !(200..300).contains(&status) {
        return Err(classify_http_error(
            "拉取 Gmail 邮件列表失败",
            status,
            &list_text,
        ));
    }
    let list: MessageListResponse = serde_json::from_str(&list_text)
        .map_err(|err| GmailApiError::permanent(format!("解析 Gmail 邮件列表失败: {err}")))?;
    if list.messages.is_empty() {
        return Ok(GmailFetchResult {
            records: Vec::new(),
            complete: true,
            first_error: None,
        });
    }

    let ids: Vec<String> = list.messages.into_iter().map(|item| item.id).collect();
    let next_index = AtomicUsize::new(0);
    let worker_count = METADATA_FETCH_CONCURRENCY.min(ids.len());
    let results_sink: Mutex<Vec<Result<GmailMessageRecord, GmailApiError>>> =
        Mutex::new(Vec::with_capacity(ids.len()));

    // 固定 worker 池按原子下标拉取，彻底消除分批等待造成的队头阻塞
    std::thread::scope(|scope| {
        for _ in 0..worker_count {
            let client_ref = &client;
            let ids_ref = &ids;
            let cursor_ref = &next_index;
            let sink_ref = &results_sink;
            scope.spawn(move || loop {
                let idx = cursor_ref.fetch_add(1, Ordering::Relaxed);
                if idx >= ids_ref.len() {
                    break;
                }
                let item_res = fetch_single_metadata(client_ref, access_token, &ids_ref[idx]);
                if let Ok(mut guard) = sink_ref.lock() {
                    guard.push(item_res);
                }
            });
        }
    });

    let all_results = results_sink
        .into_inner()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let mut records = Vec::with_capacity(ids.len());
    let mut complete = true;
    let mut first_api_error: Option<GmailApiError> = None;
    let mut auth_error: Option<GmailApiError> = None;

    for item in all_results {
        match item {
            Ok(record) => records.push(record),
            Err(err) if err.is_not_found() => {
                // 单封邮件在列表与拉详情间隙被远端删除，不破坏本次快照完整性
            }
            Err(err) => {
                if err.is_unauthorized() && auth_error.is_none() {
                    auth_error = Some(err.clone());
                }
                complete = false;
                if first_api_error.is_none() {
                    first_api_error = Some(err);
                }
            }
        }
    }

    // 401 令牌失效直接上抛，便于上层立刻触发刷新令牌并重试
    if let Some(err) = auth_error {
        return Err(err);
    }

    if records.is_empty() {
        if let Some(err) = first_api_error.take() {
            return Err(err);
        }
    }

    records.sort_by(|left, right| {
        right
            .header
            .date_ts
            .cmp(&left.header.date_ts)
            .then_with(|| right.header.uid.cmp(&left.header.uid))
    });
    Ok(GmailFetchResult {
        records,
        complete,
        first_error: first_api_error.map(|err| err.message),
    })
}

/// 拉取单封 Gmail 邮件的轻量 metadata（仅邮件头 + 摘要 + internalDate + 标签），
/// 遇到 429 / 5xx / 临时网络错时按指数退避最多重试 2 次。
fn fetch_single_metadata(
    client: &reqwest::blocking::Client,
    access_token: &str,
    message_id: &str,
) -> Result<GmailMessageRecord, GmailApiError> {
    let safe_id = encode_message_id_segment(message_id)?;
    let url = format!(
        "{GMAIL_API_BASE}/messages/{safe_id}?format=metadata\
         &metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=To&metadataHeaders=Cc\
         &metadataHeaders=Date&metadataHeaders=Message-Id"
    );

    let mut attempt = 0usize;
    loop {
        match fetch_single_metadata_once(client, access_token, &url) {
            Ok(record) => return Ok(record),
            Err(err) if err.retryable && attempt < METADATA_RETRY_DELAYS_MS.len() => {
                let delay_ms = METADATA_RETRY_DELAYS_MS[attempt];
                attempt += 1;
                std::thread::sleep(Duration::from_millis(delay_ms));
            }
            Err(err) => return Err(err),
        }
    }
}

/// 执行单次 metadata HTTP 请求
fn fetch_single_metadata_once(
    client: &reqwest::blocking::Client,
    access_token: &str,
    url: &str,
) -> Result<GmailMessageRecord, GmailApiError> {
    let response = client
        .get(url)
        .bearer_auth(access_token)
        .send()
        .map_err(|err| GmailApiError::network(format!("拉取 Gmail 邮件头失败: {err}")))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .map_err(|err| GmailApiError::network(format!("读取 Gmail 邮件头响应失败: {err}")))?;
    if !(200..300).contains(&status) {
        return Err(classify_http_error("拉取 Gmail 邮件头失败", status, &text));
    }
    let meta: MessageMetadataResponse = serde_json::from_str(&text)
        .map_err(|err| GmailApiError::permanent(format!("解析 Gmail 邮件头失败: {err}")))?;
    Ok(parse_metadata_record(meta))
}

/// 按 Gmail Message ID 拉取原始 RFC 5322 字节（供正文与大附件解析复用，90 秒超时）
fn fetch_raw_bytes(access_token: &str, message_id: &str) -> Result<Vec<u8>, GmailApiError> {
    let safe_id = encode_message_id_segment(message_id)?;
    let client = build_google_http_client_with_timeout(
        GMAIL_API_HOST,
        Duration::from_secs(LARGE_TRANSFER_TIMEOUT_SECS),
    )
    .map_err(GmailApiError::network)?;
    let url = format!("{GMAIL_API_BASE}/messages/{safe_id}?format=raw");
    let response = client
        .get(&url)
        .bearer_auth(access_token)
        .send()
        .map_err(|err| GmailApiError::network(format!("拉取 Gmail 邮件正文失败: {err}")))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .map_err(|err| GmailApiError::network(format!("读取 Gmail 正文响应失败: {err}")))?;
    if !(200..300).contains(&status) {
        return Err(classify_http_error(
            "拉取 Gmail 邮件正文失败",
            status,
            &text,
        ));
    }
    let payload: RawMessageResponse = serde_json::from_str(&text)
        .map_err(|err| GmailApiError::permanent(format!("解析 Gmail 原始邮件响应失败: {err}")))?;
    let raw_b64 = payload
        .raw
        .as_deref()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| GmailApiError::permanent("Gmail 未返回邮件原始内容"))?;
    decode_gmail_raw(raw_b64).map_err(GmailApiError::permanent)
}

/// 按 Gmail Message ID 拉取正文（HTML + 纯文本 + 内嵌 cid 图片 + 独立附件元数据）
pub fn fetch_body(access_token: &str, message_id: &str) -> Result<FetchedBody, GmailApiError> {
    let raw = fetch_raw_bytes(access_token, message_id)?;
    Ok(parse_body(&raw))
}

/// 按 Gmail Message ID 拉取独立附件完整载荷（供转发或下载）
pub fn fetch_attachments(
    access_token: &str,
    message_id: &str,
) -> Result<Vec<MailAttachmentData>, GmailApiError> {
    let raw = fetch_raw_bytes(access_token, message_id)?;
    Ok(parse_attachments(&raw))
}

/// 按 Gmail Message ID 精准拉取单个目标附件原始字节（供后端直接落盘）
pub fn fetch_single_attachment(
    access_token: &str,
    message_id: &str,
    attachment_id: Option<&str>,
    attachment_name: &str,
    attachment_size: Option<usize>,
) -> Result<crate::mail::mime::Attachment, GmailApiError> {
    let raw = fetch_raw_bytes(access_token, message_id)?;
    crate::mail::imap_client::extract_single_attachment(
        &raw,
        attachment_id,
        attachment_name,
        attachment_size,
    )
    .map_err(GmailApiError::permanent)
}

/// 同步单封 Gmail 邮件的已读 / 未读状态（增删 `UNREAD` 标签）
pub fn store_seen(access_token: &str, message_id: &str, seen: bool) -> Result<(), GmailApiError> {
    let safe_id = encode_message_id_segment(message_id)?;
    let client = build_google_http_client(GMAIL_API_HOST).map_err(GmailApiError::network)?;
    let url = format!("{GMAIL_API_BASE}/messages/{safe_id}/modify");
    let payload = if seen {
        ModifyLabelsRequest {
            add_label_ids: Vec::new(),
            remove_label_ids: vec!["UNREAD"],
        }
    } else {
        ModifyLabelsRequest {
            add_label_ids: vec!["UNREAD"],
            remove_label_ids: Vec::new(),
        }
    };
    let response = client
        .post(&url)
        .bearer_auth(access_token)
        .json(&payload)
        .send()
        .map_err(|err| GmailApiError::network(format!("更新 Gmail 已读状态失败: {err}")))?;
    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        let text = response.text().unwrap_or_default();
        return Err(classify_http_error(
            "更新 Gmail 已读状态失败",
            status,
            &text,
        ));
    }
    Ok(())
}

/// 通过 Gmail API 媒体上传端点（HTTPS 443）直接发送原始 RFC 5322 MIME 字节（服务端自动存入「已发送」）
pub fn send_mail(access_token: &str, raw_mime: &[u8]) -> Result<String, GmailApiError> {
    let client = build_google_http_client_with_timeout(
        GMAIL_API_HOST,
        Duration::from_secs(LARGE_TRANSFER_TIMEOUT_SECS),
    )
    .map_err(GmailApiError::network)?;
    let response = client
        .post(GMAIL_UPLOAD_SEND_URL)
        .bearer_auth(access_token)
        .header("Content-Type", "message/rfc822")
        .body(raw_mime.to_vec())
        .send()
        .map_err(|err| GmailApiError::network(format!("通过 Gmail API 发件失败: {err}")))?;
    let status = response.status().as_u16();
    let text = response
        .text()
        .map_err(|err| GmailApiError::network(format!("读取 Gmail 发件响应失败: {err}")))?;
    if !(200..300).contains(&status) {
        return Err(classify_http_error("Gmail API 发件失败", status, &text));
    }
    let sent: SendMessageResponse =
        serde_json::from_str(&text).unwrap_or(SendMessageResponse { id: String::new() });
    Ok(sent.id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_gmail_uid_is_deterministic_and_nonzero() {
        let a = stable_gmail_uid("18c9f2a100001");
        let b = stable_gmail_uid("18c9f2a100001");
        let c = stable_gmail_uid("18c9f2a100002");
        assert_eq!(a, b);
        assert_ne!(a, 0);
        assert_ne!(a, c);
    }

    #[test]
    fn parses_gmail_metadata_with_local_time_and_html_entities() {
        let sample = r#"{
            "id": "19a0bc123456",
            "labelIds": ["INBOX", "UNREAD"],
            "snippet": "Hello &amp; welcome &#39;Deck Pane&#39; &quot;v1.2&quot;",
            "internalDate": "1797400800000",
            "payload": {
                "headers": [
                    { "name": "Subject", "value": "Google 安全提醒" },
                    { "name": "From", "value": "Google <no-reply@accounts.google.com>" },
                    { "name": "To", "value": "me@gmail.com" },
                    { "name": "Cc", "value": "王五 <ww@gmail.com>" },
                    { "name": "Message-ID", "value": "<gm-1@google.com>" }
                ]
            }
        }"#;
        let meta: MessageMetadataResponse = serde_json::from_str(sample).unwrap();
        let record = parse_metadata_record(meta);

        assert_eq!(record.remote_id, "19a0bc123456");
        assert_eq!(record.header.uid, stable_gmail_uid("19a0bc123456"));
        assert_eq!(record.header.subject, "Google 安全提醒");
        assert_eq!(
            record.header.sender,
            "Google <no-reply@accounts.google.com>"
        );
        assert_eq!(record.header.recipients, "me@gmail.com");
        assert_eq!(record.header.cc, "王五 <ww@gmail.com>");
        assert_eq!(
            record.header.message_id.as_deref(),
            Some("<gm-1@google.com>")
        );
        assert_eq!(
            record.header.snippet,
            "Hello & welcome 'Deck Pane' \"v1.2\""
        );
        assert_eq!(record.header.date_ts, 1_797_400_800);
        assert_eq!(
            record.header.date_display,
            format_local_timestamp(1_797_400_800)
        );
        assert!(!record.header.seen);
    }

    #[test]
    fn decodes_base64url_raw_and_formats_google_api_hints() {
        let raw_mail = b"Subject: test\r\n\r\nhello world";
        let encoded = URL_SAFE_NO_PAD.encode(raw_mail);
        assert_eq!(decode_gmail_raw(&encoded).unwrap(), raw_mail);

        let disabled = format_google_api_error(
            "Gmail API 连接失败",
            403,
            r#"{"error":{"message":"Gmail API has not been used in project 123 before or it is disabled."}}"#,
        );
        assert!(disabled.contains("启用「Gmail API」"));

        let expired = format_google_api_error("Gmail API 连接失败", 401, "{}");
        assert!(expired.contains("重新点击「Gmail 授权」"));
    }

    #[test]
    fn classifies_gmail_http_errors_and_validates_message_id_segments() {
        let auth = classify_http_error("发件失败", 401, "{}");
        assert_eq!(auth.kind, GmailApiErrorKind::Auth);
        assert!(!auth.retryable);
        assert!(auth.is_unauthorized());

        let too_large = classify_http_error("发件失败", 413, "{}");
        assert_eq!(too_large.kind, GmailApiErrorKind::TooLarge);
        assert!(!too_large.retryable);

        let rate_limited = classify_http_error("拉取失败", 429, "{}");
        assert_eq!(rate_limited.kind, GmailApiErrorKind::ServerTemp);
        assert!(rate_limited.retryable);

        let server_err = classify_http_error("拉取失败", 503, "{}");
        assert_eq!(server_err.kind, GmailApiErrorKind::ServerTemp);
        assert!(server_err.retryable);

        let bad_req = classify_http_error("发件失败", 400, "{}");
        assert_eq!(bad_req.kind, GmailApiErrorKind::ServerPermanent);
        assert!(!bad_req.retryable);

        assert_eq!(
            encode_message_id_segment("19a0bc123456").unwrap(),
            "19a0bc123456"
        );
        assert_eq!(
            encode_message_id_segment("id?foo=1").unwrap(),
            "id%3Ffoo%3D1"
        );
        assert!(encode_message_id_segment("../messages").is_err());
        assert!(encode_message_id_segment("a/b").is_err());
        assert!(encode_message_id_segment("").is_err());
    }

    #[test]
    fn falls_back_to_date_header_when_internal_date_is_missing() {
        let sample = r#"{
            "id": "19a0bc999",
            "labelIds": ["INBOX"],
            "snippet": "test",
            "payload": {
                "headers": [
                    { "name": "Subject", "value": "Fallback Date" },
                    { "name": "Date", "value": "Wed, 16 Dec 2026 06:00:00 +0000" }
                ]
            }
        }"#;
        let meta: MessageMetadataResponse = serde_json::from_str(sample).unwrap();
        let record = parse_metadata_record(meta);
        assert_eq!(record.header.date_ts, 1_797_400_800);
    }
}
