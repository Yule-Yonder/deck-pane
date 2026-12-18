// IMAP 短连接客户端：TLS/STARTTLS 建连、登录后 RFC 2971 ID 声明、
// LOGIN/PLAIN/XOAUTH2 认证、邮件头批量拉取、正文按 UID 懒加载与 \Seen 标记同步
use crate::mail::mime::MAX_ATTACHMENT_BYTES;
use crate::mail::presets::build_imap_id_command;
use crate::mail::presets::preset_for;
use crate::mail::presets::TlsMode;
use crate::storage::mail_db::{MailAttachmentData, MailAttachmentMeta};
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use chrono::DateTime as ChronoDateTime;
use chrono::Local;
use imap::types::Flag;
use imap::types::NameAttribute;
use imap::Authenticator;
use imap::Client;
use imap::Session;
use mail_parser::AddressList;
use mail_parser::DateTime;
use mail_parser::Message;
use mail_parser::MessageParser;
use mail_parser::PartKind;
use native_tls::Protocol;
use native_tls::TlsConnector;
use native_tls::TlsStream;
use serde::Serialize;
use std::io::ErrorKind;
use std::io::Read;
use std::io::Write;
use std::net::TcpStream;
use std::sync::atomic::AtomicBool;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;
use std::time::SystemTime;
use std::time::UNIX_EPOCH;

/// TCP 建连超时时间（秒）
const CONNECT_TIMEOUT_SECS: u64 = 20;

/// IMAP 单次读写超时时间（秒）
const IO_TIMEOUT_SECS: u64 = 60;

/// 单批拉取的最大邮件数（控制解析峰值内存）
const FETCH_BATCH_SIZE: usize = 8;

/// 列表同步阶段单封邮件最多预读的原始字节数（涵盖完整邮件头与正文摘要，避免下载几十 MB 附件拖超时）
const HEADER_PREVIEW_BYTES: usize = 32 * 1024;

/// 列表摘要最大字符数
pub(crate) const SNIPPET_MAX_CHARS: usize = 140;

/// 单封邮件正文缓存最大字符数（避免 SQLite 膨胀）
const BODY_MAX_CHARS: usize = 400_000;

/// 含内嵌图片的 HTML 正文最大字符数（data URL 体积较大，单独放宽上限）
const HTML_MAX_CHARS: usize = 3_000_000;

/// 单张内嵌图片原始字节上限
pub(crate) const INLINE_IMAGE_MAX_BYTES: usize = 2 * 1024 * 1024;

/// 单封邮件内嵌图片原始字节总预算（避免正文缓存与渲染内存膨胀）
pub(crate) const INLINE_IMAGE_TOTAL_BYTES: usize = 3 * 1024 * 1024;

/// 邮件列表摘要缺失时的占位主题
const EMPTY_SUBJECT: &str = "(无主题)";

/// IMAP 会话业务回调（抽出别名以满足 clippy::type_complexity）
type SessionWork<'a, S, R> = dyn Fn(&mut Session<ImapStream<S>>) -> Result<R, String> + 'a;

/// IMAP 连接目标参数（全部为非敏感公开信息）
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImapTarget {
    /// 服务商标识（`qq` / `163` / `enterprise` / `gmail`）
    pub provider: String,
    /// 邮箱地址（OAuth2 认证时作为 XOAUTH2 用户标识）
    pub email: String,
    /// IMAP 登录账号（通常与邮箱地址一致）
    pub username: String,
    /// IMAP 主机
    pub host: String,
    /// IMAP 端口
    pub port: u16,
    /// 加密方式
    pub tls_mode: TlsMode,
}

/// IMAP 认证凭据：应用专用密码、SASL PLAIN 或 OAuth2 Access Token
pub enum ImapAuth {
    /// 标准 IMAP LOGIN 认证（QQ/163/企业邮箱与 Gmail 应用专用密码）
    Password(String),
    /// SASL PLAIN 认证（部分 Exchange 部署拒绝 LOGIN 时作为兜底）
    Plain(String),
    /// Gmail XOAUTH2 SASL 认证（Bearer Access Token）
    OAuth2Bearer(String),
}

impl ImapAuth {
    /// 构造密码认证凭据
    pub fn password(password: impl Into<String>) -> Self {
        Self::Password(password.into())
    }

    /// 构造 SASL PLAIN 认证凭据
    pub fn plain(password: impl Into<String>) -> Self {
        Self::Plain(password.into())
    }

    /// 构造 OAuth2 Bearer 认证凭据
    pub fn oauth2(access_token: impl Into<String>) -> Self {
        Self::OAuth2Bearer(access_token.into())
    }
}

impl std::fmt::Debug for ImapAuth {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        let kind = match self {
            Self::Password(_) => "Password",
            Self::Plain(_) => "Plain",
            Self::OAuth2Bearer(_) => "OAuth2Bearer",
        };
        f.debug_tuple(kind).field(&"<REDACTED>").finish()
    }
}

/// 从 IMAP 拉取到的邮件头元数据（不含正文）
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedMessage {
    pub uid: u32,
    pub message_id: Option<String>,
    pub subject: String,
    pub sender: String,
    pub recipients: String,
    pub cc: String,
    pub snippet: String,
    pub date_ts: i64,
    pub date_display: String,
    pub seen: bool,
}

/// 邮件正文（纯文本、HTML 与独立附件元数据可能并存）
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FetchedBody {
    pub text: Option<String>,
    pub html: Option<String>,
    pub attachments: Vec<MailAttachmentMeta>,
}

impl FetchedBody {
    /// 判断正文是否为空（两者皆无内容）
    pub fn is_empty(&self) -> bool {
        self.text.is_none() && self.html.is_none()
    }
}

/// XOAUTH2 SASL 认证器：每轮握手都返回同一份初始响应载荷
pub struct Xoauth2Authenticator {
    payload: Vec<u8>,
}

impl Xoauth2Authenticator {
    /// 按邮箱地址与 Access Token 构造认证器
    pub fn new(email: &str, access_token: &str) -> Self {
        Self {
            payload: xoauth2_payload(email, access_token),
        }
    }
}

impl Authenticator for Xoauth2Authenticator {
    type Response = Vec<u8>;

    /// 返回未做 base64 编码的原始 XOAUTH2 载荷，由 imap 客户端统一编码后发送
    fn process(&self, _challenge: &[u8]) -> Self::Response {
        self.payload.clone()
    }
}

/// 构造 XOAUTH2 初始响应载荷：`user=<email>\x01auth=Bearer <token>\x01\x01`
pub fn xoauth2_payload(email: &str, access_token: &str) -> Vec<u8> {
    format!("user={email}\u{1}auth=Bearer {access_token}\u{1}\u{1}").into_bytes()
}

/// SASL PLAIN 认证器：部分 Exchange 部署不接受 IMAP LOGIN，改用 PLAIN 兜底
pub struct PlainAuthenticator {
    payload: Vec<u8>,
}

impl PlainAuthenticator {
    /// 按登录账号与密码构造认证器
    pub fn new(username: &str, password: &str) -> Self {
        Self {
            payload: sasl_plain_payload(username, password),
        }
    }
}

impl Authenticator for PlainAuthenticator {
    type Response = Vec<u8>;

    /// 返回未做 base64 编码的原始 PLAIN 载荷，由 imap 客户端统一编码后发送
    fn process(&self, _challenge: &[u8]) -> Self::Response {
        self.payload.clone()
    }
}

/// 构造 SASL PLAIN 初始响应载荷：`\x00<username>\x00<password>`（授权身份留空）
pub fn sasl_plain_payload(username: &str, password: &str) -> Vec<u8> {
    format!("\u{0}{username}\u{0}{password}").into_bytes()
}

/// 会话执行失败信息：区分「服务器拒绝凭据」与其它错误，供认证机制兜底判定
#[derive(Debug)]
struct SessionFailure {
    message: String,
    auth_rejected: bool,
}

impl SessionFailure {
    /// 传输、协议或业务层错误（不触发认证机制重试）
    fn other(message: String) -> Self {
        Self {
            message,
            auth_rejected: false,
        }
    }

    /// 认证被服务端拒绝（可尝试换用其它 SASL 机制）
    fn login(context: &str, err: &imap::Error) -> Self {
        Self {
            message: format!("{context}: {err}"),
            auth_rejected: is_auth_rejection(err),
        }
    }
}

/// 判断 IMAP 错误是否属于「服务器拒绝凭据」：仅 `NO` / `BAD` 响应才值得换机制重试，
/// 网络中断、TLS 失败与解析错误都不应重复消耗连接。
fn is_auth_rejection(err: &imap::Error) -> bool {
    matches!(err, imap::Error::No(_) | imap::Error::Bad(_))
}

/// 包装底层明文 IMAP 流：仅在发送 RFC 2971 `ID` 命令期间过滤服务端返回的 `* ID (...)` 行。
///
/// 原因：`imap 2.4.1` 依赖的 `imap-proto 0.10` 不识别 `* ID (...)`，解析失败会直接返回错误
/// 而把紧随其后的 `a2 OK ID completed` 留在缓冲区，导致下一条命令（如 `a3 SELECT INBOX`）
/// 读到残留的 `a2`（`[97, 50]`）而触发 `assert_eq!(tag, match_tag)` panic。
/// 在 `ID` 阶段丢弃 `* ID` 行让 `imap` 顺利消费 `a2 OK`，其余阶段零拷贝直通。
struct ImapStream<S> {
    inner: S,
    filter_id_response: Arc<AtomicBool>,
    pending: Vec<u8>,
    pending_pos: usize,
}

impl<S> ImapStream<S> {
    fn new(inner: S, filter_id_response: Arc<AtomicBool>) -> Self {
        Self {
            inner,
            filter_id_response,
            pending: Vec::new(),
            pending_pos: 0,
        }
    }
}

/// 判断一行 IMAP 响应是否为 RFC 2971 `* ID ...` 非标记响应
fn is_untagged_id_line(line: &[u8]) -> bool {
    let trimmed = line
        .iter()
        .position(|byte| !matches!(byte, b' ' | b'\t'))
        .map(|start| &line[start..])
        .unwrap_or(&[]);
    if trimmed.len() < 4 || trimmed[0] != b'*' {
        return false;
    }
    let after_star = trimmed[1..]
        .iter()
        .position(|byte| !matches!(byte, b' ' | b'\t'))
        .map(|offset| &trimmed[1 + offset..])
        .unwrap_or(&[]);
    if after_star.len() < 2 || !after_star[..2].eq_ignore_ascii_case(b"ID") {
        return false;
    }
    after_star
        .get(2)
        .map(|next| matches!(next, b' ' | b'\t' | b'(' | b'\r' | b'\n'))
        .unwrap_or(true)
}

/// 判断一行 IMAP 响应是否为非标记响应（`* ...`）或继续提示（`+ ...`）
fn is_untagged_line(line: &[u8]) -> bool {
    let trimmed = line
        .iter()
        .position(|byte| !matches!(byte, b' ' | b'\t'))
        .map(|start| &line[start..])
        .unwrap_or(&[]);
    matches!(
        trimmed,
        [b'*' | b'+', b' ' | b'\t' | b'\r' | b'\n', ..] | [b'*' | b'+']
    )
}

impl<S: Read> Read for ImapStream<S> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if buf.is_empty() {
            return Ok(0);
        }
        if self.pending_pos < self.pending.len() {
            let remaining = &self.pending[self.pending_pos..];
            let count = remaining.len().min(buf.len());
            buf[..count].copy_from_slice(&remaining[..count]);
            self.pending_pos += count;
            if self.pending_pos >= self.pending.len() {
                self.pending.clear();
                self.pending_pos = 0;
            }
            return Ok(count);
        }

        if !self.filter_id_response.load(Ordering::Acquire) {
            return self.inner.read(buf);
        }

        // 仅在 ID 握手期间逐行读取，过滤不被 imap-proto 识别的 `* ID (...)` 响应行
        loop {
            let mut line = Vec::with_capacity(128);
            let mut byte = [0u8; 1];
            loop {
                let n = match self.inner.read(&mut byte) {
                    Ok(n) => n,
                    Err(err) if err.kind() == ErrorKind::Interrupted => continue,
                    Err(err) => return Err(err),
                };
                if n == 0 {
                    break;
                }
                line.push(byte[0]);
                if byte[0] == b'\n' || line.len() >= 16_384 {
                    break;
                }
            }
            if line.is_empty() {
                self.filter_id_response.store(false, Ordering::Release);
                return Ok(0);
            }
            if is_untagged_id_line(&line) {
                continue;
            }
            // 读到带 tag 的结束行（如 `a2 OK ID completed`）后立即关闭过滤，后续全量直通
            if !is_untagged_line(&line) {
                self.filter_id_response.store(false, Ordering::Release);
            }
            let count = line.len().min(buf.len());
            buf[..count].copy_from_slice(&line[..count]);
            if count < line.len() {
                self.pending = line;
                self.pending_pos = count;
            }
            return Ok(count);
        }
    }
}

impl<S: Write> Write for ImapStream<S> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.inner.write(buf)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

/// 建连后的 IMAP 客户端类型（SSL 与 STARTTLS 最终统一为带 ID 响应过滤的 TLS 流）
type MailClient = Client<ImapStream<TlsStream<TcpStream>>>;

/// 建连后的已登录会话类型
type MailSession = Session<ImapStream<TlsStream<TcpStream>>>;

/// 构建系统原生 TLS 连接器（Windows 走 SChannel，无 OpenSSL 编译依赖）
///
/// 必须显式把最低协议限制为 TLS 1.0：native-tls 默认启用「SSLv3 + TLS1.0~1.3」掩码，
/// 该掩码在 Windows 11 上会让 SChannel 直接以 SEC_E_ALGORITHM_MISMATCH 拒绝协商；
/// 同时企业内网仍在运行的 Exchange 2010 等服务端只支持 TLS 1.0，因此排除 SSLv3
/// 并保留 TLS 1.0~1.3，既修掉默认掩码缺陷又能连上旧版企业邮箱。
pub(crate) fn build_tls_connector() -> Result<TlsConnector, String> {
    build_tls_connector_with_options(false)
}

/// 按需放开「证书域名与主机名匹配」校验（保留 CA 链与有效期校验，兼容企业内网别名主机）
pub(crate) fn build_tls_connector_with_options(
    accept_invalid_hostnames: bool,
) -> Result<TlsConnector, String> {
    TlsConnector::builder()
        .min_protocol_version(Some(min_tls_protocol()))
        .danger_accept_invalid_hostnames(accept_invalid_hostnames)
        .build()
        .map_err(|err| format!("初始化系统 TLS 失败: {err}"))
}

/// 连接器最低 TLS 协议版本：排除 SSLv3，同时兼容仅支持 TLS 1.0 的旧版企业邮箱
fn min_tls_protocol() -> Protocol {
    Protocol::Tlsv10
}

/// 建立带超时约束的 TCP 连接（自动适配系统/环境代理，代理不可达时回退直连）
fn open_tcp(host: &str, port: u16) -> Result<TcpStream, String> {
    crate::mail::proxy::connect_tcp(
        host,
        port,
        Duration::from_secs(CONNECT_TIMEOUT_SECS),
        Duration::from_secs(IO_TIMEOUT_SECS),
    )
}

/// STARTTLS 升级握手期间允许接收的最大非标记响应行数（防止错端口/异常服务端死循环）
const MAX_STARTTLS_UNTAGGED_LINES: usize = 64;

/// 读取一行原始 IMAP 响应（供 STARTTLS 升级前握手使用）
fn read_raw_line<S: Read>(stream: &mut S) -> Result<String, String> {
    let mut line = Vec::with_capacity(128);
    let mut byte = [0u8; 1];
    loop {
        let n = match stream.read(&mut byte) {
            Ok(n) => n,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) => return Err(format!("读取 IMAP 响应失败: {err}")),
        };
        if n == 0 {
            return Err("IMAP 服务器在握手阶段断开连接".to_string());
        }
        line.push(byte[0]);
        if byte[0] == b'\n' {
            break;
        }
        if line.len() > 8192 {
            return Err("IMAP 握手响应行过长".to_string());
        }
    }
    Ok(String::from_utf8_lossy(&line).to_string())
}

/// STARTTLS 响应行分类（基于按空白切分，避免 UTF-8 字节索引切片 panic）
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum StartTlsLine {
    Untagged,
    Ok,
    Rejected,
    Unexpected,
}

/// 校验明文 IMAP 问候是否为 `* OK`（大小写不敏感）
fn is_imap_ok_greeting(line: &str) -> bool {
    let mut parts = line.split_whitespace();
    matches!(
        (parts.next(), parts.next()),
        (Some("*"), Some(code)) if code.eq_ignore_ascii_case("OK")
    )
}

/// 分类解析 `a0 STARTTLS` 后的单行响应
fn classify_starttls_line(line: &str) -> StartTlsLine {
    let mut parts = line.split_whitespace();
    let Some(first) = parts.next() else {
        return StartTlsLine::Unexpected;
    };
    if first == "*" {
        return StartTlsLine::Untagged;
    }
    if first.eq_ignore_ascii_case("a0") {
        return match parts.next() {
            Some(status) if status.eq_ignore_ascii_case("OK") => StartTlsLine::Ok,
            Some(_) => StartTlsLine::Rejected,
            None => StartTlsLine::Unexpected,
        };
    }
    StartTlsLine::Unexpected
}

/// 在明文 TCP 上完成 STARTTLS 协议升级，返回升级后的 TLS 流
fn upgrade_starttls(
    mut tcp: TcpStream,
    host: &str,
    connector: &TlsConnector,
) -> Result<TlsStream<TcpStream>, String> {
    let greeting = read_raw_line(&mut tcp)?;
    if !is_imap_ok_greeting(&greeting) {
        return Err(format!("读取 IMAP 问候失败: {}", greeting.trim()));
    }
    tcp.write_all(b"a0 STARTTLS\r\n")
        .and_then(|_| tcp.flush())
        .map_err(|err| format!("发送 STARTTLS 命令失败: {err}"))?;
    let mut untagged_count = 0usize;
    loop {
        let line = read_raw_line(&mut tcp)?;
        let trimmed = line.trim();
        match classify_starttls_line(trimmed) {
            StartTlsLine::Untagged => {
                untagged_count += 1;
                if untagged_count > MAX_STARTTLS_UNTAGGED_LINES {
                    return Err("STARTTLS 响应异常：服务端返回过多非标记行".to_string());
                }
            }
            StartTlsLine::Ok => break,
            StartTlsLine::Rejected => return Err(format!("STARTTLS 被服务器拒绝: {trimmed}")),
            StartTlsLine::Unexpected => return Err(format!("STARTTLS 响应异常: {trimmed}")),
        }
    }
    connector
        .connect(host, tcp)
        .map_err(|err| format!("STARTTLS 握手失败: {err}"))
}

/// 建立 IMAP 连接：返回客户端、ID 响应过滤开关与「服务端问候是否已读取」标记
fn connect(target: &ImapTarget) -> Result<(MailClient, Arc<AtomicBool>, bool), String> {
    let connector = build_tls_connector()?;
    let id_filter = Arc::new(AtomicBool::new(false));
    match target.tls_mode {
        TlsMode::Ssl => {
            let tls = crate::mail::proxy::connect_tls(
                &target.host,
                target.port,
                Duration::from_secs(CONNECT_TIMEOUT_SECS),
                Duration::from_secs(IO_TIMEOUT_SECS),
                &connector,
            )
            .map_err(|err| match err {
                crate::mail::proxy::TlsConnectError::Tcp(msg) => msg,
                crate::mail::proxy::TlsConnectError::Tls(msg) => {
                    format!("TLS 握手失败（{}:{}）: {msg}", target.host, target.port)
                }
            })?;
            Ok((
                Client::new(ImapStream::new(tls, Arc::clone(&id_filter))),
                id_filter,
                false,
            ))
        }
        TlsMode::StartTls => {
            let tcp = open_tcp(&target.host, target.port)?;
            let tls = upgrade_starttls(tcp, &target.host, &connector)?;
            Ok((
                Client::new(ImapStream::new(tls, Arc::clone(&id_filter))),
                id_filter,
                true,
            ))
        }
    }
}

/// 在任意底层流上执行一次完整会话（LOGIN / PLAIN / XOAUTH2、RFC 2971 ID 声明、业务回调与登出）
fn run_session_on<S: Read + Write, R>(
    mut client: Client<ImapStream<S>>,
    id_filter: &Arc<AtomicBool>,
    greeting_read: bool,
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &SessionWork<'_, S, R>,
) -> Result<R, SessionFailure> {
    if !greeting_read {
        client
            .read_greeting()
            .map_err(|err| SessionFailure::other(format!("读取 IMAP 问候失败: {err}")))?;
    }

    let mut session = match auth {
        ImapAuth::Password(password) => client
            .login(&target.username, password)
            .map_err(|(err, _)| SessionFailure::login("IMAP LOGIN 失败", &err))?,
        ImapAuth::Plain(password) => client
            .authenticate(
                "PLAIN",
                &PlainAuthenticator::new(&target.username, password),
            )
            .map_err(|(err, _)| SessionFailure::login("AUTHENTICATE PLAIN 失败", &err))?,
        ImapAuth::OAuth2Bearer(access_token) => client
            .authenticate(
                "XOAUTH2",
                &Xoauth2Authenticator::new(&target.email, access_token),
            )
            .map_err(|(err, _)| SessionFailure::login("XOAUTH2 认证失败", &err))?,
    };

    // 腾讯 QQ、网易 163/126 及国内主流企业邮要求客户端「登录成功后立即」声明身份（RFC 2971 ID）：
    // 开启 id_filter 过滤不被 imap-proto 识别的 `* ID (...)` 行，确保 `a2 OK` 被正确消费，
    // 彻底避免残留 tag 造成下一条命令（如 SELECT）panic。
    if should_send_imap_id(target) {
        id_filter.store(true, Ordering::Release);
        let _ = session.run_command_and_check_ok(build_imap_id_command());
        id_filter.store(false, Ordering::Release);
    }

    let result = work(&mut session).map_err(SessionFailure::other);
    let _ = session.logout();
    result
}

/// 建连并执行一次会话（失败信息保留「是否认证被拒」标记）
fn connect_and_run<R>(
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &dyn Fn(&mut MailSession) -> Result<R, String>,
) -> Result<R, SessionFailure> {
    let (client, id_filter, greeting_read) = connect(target).map_err(SessionFailure::other)?;
    run_session_on(client, &id_filter, greeting_read, target, auth, work)
}

/// 带认证兜底地执行会话：
/// 密码类凭据先走标准 `LOGIN`，若被服务端以 NO/BAD 拒绝（Exchange 常见）
/// 则自动改用 `AUTHENTICATE PLAIN` 重连重试一次，网络类错误不重试。
fn run_with_auth<R>(
    target: &ImapTarget,
    auth: &ImapAuth,
    work: &dyn Fn(&mut MailSession) -> Result<R, String>,
) -> Result<R, String> {
    let failure = match connect_and_run(target, auth, work) {
        Ok(value) => return Ok(value),
        Err(failure) => failure,
    };
    // 仅当服务商广告 AUTH=PLAIN（QQ/企业邮箱/Gmail）且「标准 LOGIN 被拒」时才改用 PLAIN；
    // 网易 163 只广告 AUTH=XOAUTH2，重试 PLAIN 无意义，因此直接返回原始错误。
    if !preset_for(&target.provider).supports_plain_auth {
        return Err(failure.message);
    }
    let password = match auth {
        ImapAuth::Password(password) if failure.auth_rejected => password,
        _ => return Err(failure.message),
    };

    match connect_and_run(target, &ImapAuth::Plain(password.clone()), work) {
        Ok(value) => Ok(value),
        Err(retry) => Err(format!(
            "{}；已自动改用 AUTHENTICATE PLAIN 重试，仍失败: {}",
            failure.message, retry.message
        )),
    }
}

/// 测试 IMAP 连接：返回收件箱邮件总数说明
pub fn test_connection(target: &ImapTarget, auth: &ImapAuth) -> Result<String, String> {
    run_with_auth(target, auth, &|session| {
        let mailbox = session
            .select("INBOX")
            .map_err(|err| format!("打开收件箱失败: {err}"))?;
        Ok(format!("IMAP 连接成功，收件箱共 {} 封邮件", mailbox.exists))
    })
}

/// 拉取指定文件夹（`inbox` / `sent`）最近 `limit` 封邮件头元数据（按时间倒序）
pub fn fetch_recent_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    limit: u32,
) -> Result<Vec<FetchedMessage>, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        fetch_recent_in_session(session, &mailbox, limit as usize)
    })
}

/// 拉取收件箱最近 `limit` 封邮件头元数据（按时间倒序）
pub fn fetch_recent(
    target: &ImapTarget,
    auth: &ImapAuth,
    limit: u32,
) -> Result<Vec<FetchedMessage>, String> {
    fetch_recent_in_folder(target, auth, "inbox", limit)
}

/// 按文件夹与 UID 拉取单封邮件正文（纯文本与 HTML）
pub fn fetch_body_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
) -> Result<FetchedBody, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        fetch_body_in_session(session, &mailbox, uid)
    })
}

/// 按 UID 拉取收件箱单封邮件正文（纯文本与 HTML）
pub fn fetch_body(target: &ImapTarget, auth: &ImapAuth, uid: u32) -> Result<FetchedBody, String> {
    fetch_body_in_folder(target, auth, "inbox", uid)
}

/// 按文件夹与 UID 拉取单封邮件的独立附件完整载荷（供转发或下载）
pub fn fetch_attachments_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
) -> Result<Vec<MailAttachmentData>, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        session
            .select(&mailbox)
            .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
        let fetches = session
            .uid_fetch(uid.to_string().as_str(), "(UID BODY.PEEK[])")
            .map_err(|err| format!("拉取邮件附件失败: {err}"))?;
        let raw = fetches
            .iter()
            .find_map(|fetch| fetch.body())
            .ok_or_else(|| "未获取到邮件原始内容".to_string())?;
        Ok(parse_attachments(raw))
    })
}

/// 按文件夹与 UID 拉取单个目标附件原始字节（供后端直接落盘，不经 Base64 回传前端）
pub fn fetch_single_attachment_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
    attachment_id: Option<&str>,
    attachment_name: &str,
    attachment_size: Option<usize>,
) -> Result<crate::mail::mime::Attachment, String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        session
            .select(&mailbox)
            .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
        let fetches = session
            .uid_fetch(uid.to_string().as_str(), "(UID BODY.PEEK[])")
            .map_err(|err| format!("拉取邮件附件失败: {err}"))?;
        let raw = fetches
            .iter()
            .find_map(|fetch| fetch.body())
            .ok_or_else(|| "未获取到邮件原始内容".to_string())?;
        extract_single_attachment(raw, attachment_id, attachment_name, attachment_size)
    })
}

/// 同步指定文件夹单封邮件的 `\Seen` 标记到 IMAP 服务器
pub fn store_seen_in_folder(
    target: &ImapTarget,
    auth: &ImapAuth,
    folder: &str,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    let want_sent = folder.trim().eq_ignore_ascii_case("sent");
    run_with_auth(target, auth, &|session| {
        let mailbox = if want_sent {
            resolve_sent_folder(session)?
        } else {
            "INBOX".to_string()
        };
        store_seen_in_session(session, &mailbox, uid, seen)
    })
}

/// 同步收件箱单封邮件的 `\Seen` 标记到 IMAP 服务器
pub fn store_seen(
    target: &ImapTarget,
    auth: &ImapAuth,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    store_seen_in_folder(target, auth, "inbox", uid, seen)
}

/// 把已发出的原始邮件追加到服务器「已发送」文件夹，返回实际使用的文件夹名
pub fn append_to_sent(target: &ImapTarget, auth: &ImapAuth, raw: &[u8]) -> Result<String, String> {
    run_with_auth(target, auth, &|session| {
        let folder = resolve_sent_folder(session)?;
        session
            .append_with_flags(&folder, raw, &[Flag::Seen])
            .map_err(|err| format!("写入「已发送」失败（{folder}）: {err}"))?;
        Ok(folder)
    })
}

/// 优先按 `\Sent` 特殊用途标记识别文件夹，其次按名称兜底
fn resolve_sent_folder(session: &mut MailSession) -> Result<String, String> {
    let names = session
        .list(Some(""), Some("*"))
        .map_err(|err| format!("列出邮箱文件夹失败: {err}"))?;
    let by_attribute = names.iter().find(|name| {
        name.attributes()
            .iter()
            .any(|attribute| matches!(attribute, NameAttribute::Custom(value) if value.eq_ignore_ascii_case("\\Sent")))
    });
    by_attribute
        .or_else(|| names.iter().find(|name| is_sent_folder_name(name.name())))
        .map(|name| name.name().to_string())
        .ok_or_else(|| "未能识别「已发送」文件夹，可先在网页端确认文件夹名称".to_string())
}

/// 文件夹名兜底匹配（部分 Exchange 不返回 `\Sent` 标记）
fn is_sent_folder_name(name: &str) -> bool {
    let lowered = name.to_ascii_lowercase();
    lowered.contains("sent") || name.contains("已发送")
}

/// 判断当前连接目标是否应在登录后发送 RFC 2971 `ID` 客户端身份声明
///
/// 除内置 QQ / 163 预设外，挂在「企业邮箱」下的网易企业邮 / 腾讯企业邮同样强制要求 ID 握手。
fn should_send_imap_id(target: &ImapTarget) -> bool {
    if preset_for(&target.provider).send_imap_id {
        return true;
    }
    let host = target.host.trim().to_ascii_lowercase();
    host.ends_with(".163.com")
        || host.ends_with(".126.com")
        || host.ends_with(".yeah.net")
        || host.ends_with(".netease.com")
        || host.ends_with(".qq.com")
}

/// 在已登录会话的指定文件夹中按序号倒序拉取最近若干封邮件（轻量预读 + INTERNALDATE + 分批控制内存）
fn fetch_recent_in_session(
    session: &mut MailSession,
    mailbox: &str,
    limit: usize,
) -> Result<Vec<FetchedMessage>, String> {
    let mailbox_info = session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;

    let exists = mailbox_info.exists;
    if exists == 0 {
        return Ok(Vec::new());
    }

    // RFC 3501 §2.3.1.1 规定文件夹内序号与 UID 严格同序递增：
    // 直接按 `start..=exists` 取最新 N 封，避免大邮箱 `UID SEARCH ALL` 返回数万 UID 导致超时或解析异常。
    let take = limit.clamp(1, exists as usize) as u32;
    let start_seq = exists.saturating_sub(take).saturating_add(1);
    let mut messages: Vec<FetchedMessage> = Vec::with_capacity(take as usize);
    let preview_query = format!("(UID FLAGS INTERNALDATE BODY.PEEK[]<0.{HEADER_PREVIEW_BYTES}>)");

    // 从最新邮件往较旧邮件分批拉取，每批仅预读前 32KB 避免大附件拖垮列表同步
    let mut batch_end = exists;
    loop {
        let batch_start = batch_end
            .saturating_sub(FETCH_BATCH_SIZE as u32 - 1)
            .max(start_seq);
        let seq_range = format!("{batch_start}:{batch_end}");
        let mut batch_items = fetch_header_batch(session, &seq_range, &preview_query)?;
        messages.append(&mut batch_items);

        if batch_start <= start_seq {
            break;
        }
        batch_end = batch_start - 1;
    }

    messages.sort_by(|left, right| {
        right
            .date_ts
            .cmp(&left.date_ts)
            .then_with(|| right.uid.cmp(&left.uid))
    });
    Ok(messages)
}

/// 判断 `BODY.PEEK[]<0.N>` 失败后是否值得降级到 `BODY.PEEK[HEADER]`：
/// 仅协议拒绝或解析错误才降级；IO/超时/断连错误直接返回，避免消耗双倍 60s 超时。
fn should_fallback_to_header_fetch(err: &imap::Error) -> bool {
    matches!(
        err,
        imap::Error::Bad(_) | imap::Error::No(_) | imap::Error::Parse(_)
    )
}

/// 判断预读字节流中是否已包含 RFC 5322 头/正文分隔空行（`\r\n\r\n` 或 `\n\n`）
fn has_header_body_separator(raw: &[u8]) -> bool {
    raw.windows(4).any(|w| w == b"\r\n\r\n") || raw.windows(2).any(|w| w == b"\n\n")
}

/// 拉取单批邮件的列表元数据：优先预读前 32KB 原文（兼顾头信息与列表摘要），
/// 若服务端不支持 partial fetch（`<0.N>`）导致协议/解析错误或空结果，自动降级为 `BODY.PEEK[HEADER]`；
/// 若个别超长头邮件在 32KB 截断前未出现头尾分隔符，单独补拉完整 `BODY.PEEK[HEADER]`。
fn fetch_header_batch(
    session: &mut MailSession,
    seq_range: &str,
    preview_query: &str,
) -> Result<Vec<FetchedMessage>, String> {
    let parsed_preview = match session.fetch(seq_range, preview_query) {
        Ok(fetches) => {
            let mut items = parse_fetch_headers(fetches.iter());
            if !items.is_empty() {
                // 检测超长邮件头（>32KB 且未读到头尾空行分隔符）并按 UID 补拉一次完整邮件头
                let truncated_uids: Vec<u32> = fetches
                    .iter()
                    .filter_map(|fetch| {
                        let uid = fetch.uid?;
                        let raw = fetch.body()?;
                        if raw.len() >= HEADER_PREVIEW_BYTES && !has_header_body_separator(raw) {
                            Some(uid)
                        } else {
                            None
                        }
                    })
                    .collect();
                if !truncated_uids.is_empty() {
                    let uid_list = truncated_uids
                        .iter()
                        .map(u32::to_string)
                        .collect::<Vec<_>>()
                        .join(",");
                    if let Ok(full_headers) =
                        session.uid_fetch(&uid_list, "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER])")
                    {
                        let replacements: std::collections::HashMap<u32, FetchedMessage> =
                            parse_fetch_headers(full_headers.iter())
                                .into_iter()
                                .map(|msg| (msg.uid, msg))
                                .collect();
                        for item in &mut items {
                            if let Some(fixed) = replacements.get(&item.uid) {
                                *item = fixed.clone();
                            }
                        }
                    }
                }
                return Ok(items);
            }
            None
        }
        Err(err) => {
            if !should_fallback_to_header_fetch(&err) {
                return Err(format!("拉取邮件内容失败: {err}"));
            }
            Some(err)
        }
    };

    // 兜底：部分老旧或定制 IMAP 服务器不支持 `BODY.PEEK[]<0.N>`，回退到标准 `BODY.PEEK[HEADER]`
    let fallback = session
        .fetch(seq_range, "(UID FLAGS INTERNALDATE BODY.PEEK[HEADER])")
        .map_err(|fallback_err| match parsed_preview {
            Some(primary_err) => {
                format!("拉取邮件内容失败: {primary_err}（降级拉取邮件头仍失败: {fallback_err}）")
            }
            None => format!("拉取邮件头失败: {fallback_err}"),
        })?;
    Ok(parse_fetch_headers(fallback.iter()))
}

/// 将 IMAP `FETCH` 响应集合解析为列表元数据（兼容 partial body 与 header-only）
fn parse_fetch_headers<'a>(
    fetches: impl Iterator<Item = &'a imap::types::Fetch>,
) -> Vec<FetchedMessage> {
    let mut items = Vec::new();
    for fetch in fetches {
        let Some(uid) = fetch.uid else {
            continue;
        };
        let seen = fetch.flags().iter().any(|flag| matches!(flag, Flag::Seen));
        let internal_date_ts = fetch.internal_date().map(|dt| dt.timestamp());
        if let Some(raw) = fetch.body().or_else(|| fetch.header()) {
            items.push(parse_raw_message_with_internal_date(
                uid,
                raw,
                seen,
                internal_date_ts,
            ));
        }
    }
    items
}

/// 在已登录会话的指定文件夹中按 UID 拉取正文
fn fetch_body_in_session(
    session: &mut MailSession,
    mailbox: &str,
    uid: u32,
) -> Result<FetchedBody, String> {
    session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
    let fetches = session
        .uid_fetch(uid.to_string().as_str(), "(UID BODY.PEEK[])")
        .map_err(|err| format!("拉取邮件正文失败: {err}"))?;
    let raw = fetches
        .iter()
        .find_map(|fetch| fetch.body())
        .ok_or_else(|| "未获取到邮件正文内容".to_string())?;
    Ok(parse_body(raw))
}

/// 在已登录会话的指定文件夹中设置或清除 `\Seen` 标记
fn store_seen_in_session(
    session: &mut MailSession,
    mailbox: &str,
    uid: u32,
    seen: bool,
) -> Result<(), String> {
    session
        .select(mailbox)
        .map_err(|err| format!("打开邮箱文件夹（{mailbox}）失败: {err}"))?;
    let query = if seen {
        "+FLAGS (\\Seen)"
    } else {
        "-FLAGS (\\Seen)"
    };
    session
        .uid_store(uid.to_string().as_str(), query)
        .map_err(|err| format!("同步邮件已读状态失败: {err}"))?;
    Ok(())
}

/// 解析单封原始邮件为列表元数据（主题、收发件人、摘要、时间与已读状态）
pub fn parse_raw_message(uid: u32, raw: &[u8], seen: bool) -> FetchedMessage {
    parse_raw_message_with_internal_date(uid, raw, seen, None)
}

/// 解析单封原始邮件为列表元数据；若提供服务器 `INTERNALDATE` 时间戳则优先作为收信时间基准，
/// 彻底规避发件端时区错乱、`CST` (-0600/+0800) 歧义与伪造未来时间把新邮件顶出列表。
pub fn parse_raw_message_with_internal_date(
    uid: u32,
    raw: &[u8],
    seen: bool,
    internal_date_ts: Option<i64>,
) -> FetchedMessage {
    let Some(message) = MessageParser::new().parse(raw) else {
        let (date_ts, date_display) = internal_date_ts
            .map(|ts| (ts, format_local_timestamp(ts)))
            .unwrap_or_else(current_timestamp);
        return FetchedMessage {
            uid,
            message_id: None,
            subject: EMPTY_SUBJECT.to_string(),
            sender: String::new(),
            recipients: String::new(),
            cc: String::new(),
            snippet: String::new(),
            date_ts,
            date_display,
            seen,
        };
    };

    let subject = message
        .subject()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or(EMPTY_SUBJECT)
        .to_string();
    let (date_ts, date_display) = match internal_date_ts {
        Some(ts) => (ts, format_local_timestamp(ts)),
        None => message
            .date()
            .filter(DateTime::is_valid)
            .map(|date| {
                let ts = date.to_timestamp();
                (ts, format_local_timestamp(ts))
            })
            .unwrap_or_else(current_timestamp),
    };

    FetchedMessage {
        uid,
        message_id: message.message_id().map(str::to_string),
        subject,
        sender: format_address_list(message.from()),
        recipients: format_address_list(message.to()),
        cc: format_address_list(message.cc()),
        snippet: build_snippet(&message),
        date_ts,
        date_display,
        seen,
    }
}

/// 解析单封原始邮件正文：仅取原生 text/plain 与 text/html 正文，
/// 避免 mail-parser 按 RFC 8621 在缺失版本时互相转换导致同一内容重复渲染
pub fn parse_body(raw: &[u8]) -> FetchedBody {
    let Some(message) = MessageParser::new().parse(raw) else {
        return FetchedBody::default();
    };

    let text = first_native_text(&message).map(|body| truncate_chars(&body, BODY_MAX_CHARS));
    let raw_html = first_native_html(&message);
    let attachments = extract_attachment_metas(&message, raw_html.as_deref());
    let html = raw_html.map(|body| {
        // 内嵌图片（cid:）在离线阅读时无法解析，就地转成 data URL 供沙箱只读渲染
        let inlined = inline_cid_images(&body, &message);
        truncate_chars(&inlined, HTML_MAX_CHARS)
    });
    if text.is_none() && html.is_none() {
        // 既无原生纯文本也无原生 HTML 时，回退至解析器转换后的纯文本
        let fallback = message
            .text_bodies()
            .find(|body| !body.trim().is_empty())
            .map(|body| truncate_chars(&body, BODY_MAX_CHARS));
        return FetchedBody {
            text: fallback,
            html: None,
            attachments,
        };
    }
    FetchedBody {
        text,
        html,
        attachments,
    }
}

/// 判断 MIME 附件是否为已被 HTML `cid:` 引用的内嵌图片
fn is_inlined_cid_image(part: &mail_parser::MessagePart<'_>, raw_html: Option<&str>) -> bool {
    let Some(content_id) = part
        .content_id()
        .map(str::trim)
        .map(|value| value.trim_matches(['<', '>']))
        .filter(|value| !value.is_empty())
    else {
        return false;
    };
    let Some(content_type) = part.content_type() else {
        return false;
    };
    if !content_type.ctype().eq_ignore_ascii_case("image") {
        return false;
    }
    let is_inline_disp = part
        .content_disposition()
        .is_some_and(|disp| disp.ctype().eq_ignore_ascii_case("inline"));
    if is_inline_disp {
        return true;
    }
    let encoded_cid = content_id.replace('@', "%40");
    raw_html.is_some_and(|html| html.contains(content_id) || html.contains(&encoded_cid))
}

/// 抽取单封邮件的独立附件列表（过滤已在正文内嵌的 cid 图片）
fn collect_standalone_attachments(
    message: &Message<'_>,
    raw_html: Option<&str>,
) -> Vec<(String, String, Vec<u8>)> {
    let mut items = Vec::new();
    for (idx, part) in message.attachments().enumerate() {
        if is_inlined_cid_image(&part, raw_html) {
            continue;
        }
        let bytes = part.decoded();
        let name = part
            .attachment_name()
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("attachment-{}", idx + 1));
        let mime = part
            .content_type()
            .map(|ct| {
                let sub = ct.subtype().unwrap_or("octet-stream");
                format!("{}/{}", ct.ctype(), sub)
            })
            .unwrap_or_else(|| "application/octet-stream".to_string());
        items.push((name, mime, bytes.into_owned()));
    }
    items
}

fn extract_attachment_metas(
    message: &Message<'_>,
    raw_html: Option<&str>,
) -> Vec<MailAttachmentMeta> {
    collect_standalone_attachments(message, raw_html)
        .into_iter()
        .enumerate()
        .map(|(idx, (name, mime, bytes))| MailAttachmentMeta {
            id: format!("imap-{idx}"),
            name,
            mime,
            size: bytes.len(),
        })
        .collect()
}

/// 从原始 MIME 邮件解析独立附件完整载荷（超限附件仅标记 too_large）
pub fn parse_attachments(raw: &[u8]) -> Vec<MailAttachmentData> {
    let Some(message) = MessageParser::new().parse(raw) else {
        return Vec::new();
    };
    let raw_html = first_native_html(&message);
    collect_standalone_attachments(&message, raw_html.as_deref())
        .into_iter()
        .map(|(name, mime, bytes)| {
            let size = bytes.len();
            if size > MAX_ATTACHMENT_BYTES {
                MailAttachmentData {
                    name,
                    mime,
                    size,
                    data_base64: String::new(),
                    too_large: true,
                }
            } else {
                MailAttachmentData {
                    name,
                    mime,
                    size,
                    data_base64: BASE64_STANDARD.encode(&bytes),
                    too_large: false,
                }
            }
        })
        .collect()
}

/// 从原始 MIME 邮件精准提取单个目标附件原始字节（优先按 `imap-{idx}` 匹配，次按名称+大小/名称匹配）
pub fn extract_single_attachment(
    raw: &[u8],
    attachment_id: Option<&str>,
    attachment_name: &str,
    attachment_size: Option<usize>,
) -> Result<crate::mail::mime::Attachment, String> {
    let message = MessageParser::new()
        .parse(raw)
        .ok_or_else(|| "解析邮件附件内容失败".to_string())?;
    let raw_html = first_native_html(&message);
    let mut items = collect_standalone_attachments(&message, raw_html.as_deref());

    let matched_idx = attachment_id
        .and_then(|id| id.strip_prefix("imap-"))
        .and_then(|num| num.parse::<usize>().ok())
        .filter(|&idx| idx < items.len() && items[idx].0 == attachment_name)
        .or_else(|| {
            attachment_size.and_then(|size| {
                items
                    .iter()
                    .position(|(name, _, bytes)| name == attachment_name && bytes.len() == size)
            })
        })
        .or_else(|| {
            items
                .iter()
                .position(|(name, _, _)| name == attachment_name)
        })
        .ok_or_else(|| format!("未找到附件「{attachment_name}」"))?;

    let (name, mime, data) = items.swap_remove(matched_idx);
    if data.len() > crate::mail::mime::MAX_DOWNLOAD_ATTACHMENT_BYTES {
        return Err(format!(
            "附件「{name}」超出 50 MB 下载限制，建议在网页端下载"
        ));
    }
    Ok(crate::mail::mime::Attachment { name, mime, data })
}

/// 将 HTML 中的 `cid:` 内嵌图片引用替换为 `data:` URL（受单图与总预算限制）
fn inline_cid_images(html: &str, message: &Message<'_>) -> String {
    let mut replacements: Vec<(String, String)> = Vec::new();
    let mut budget = INLINE_IMAGE_TOTAL_BYTES;

    for part in message.parts() {
        let Some(content_id) = part
            .content_id()
            .map(str::trim)
            .map(|value| value.trim_matches(['<', '>']))
            .filter(|value| !value.is_empty())
        else {
            continue;
        };
        let Some(content_type) = part.content_type() else {
            continue;
        };
        if !content_type.ctype().eq_ignore_ascii_case("image") {
            continue;
        }
        let subtype = content_type.subtype().unwrap_or("png");
        let bytes = part.decoded();
        if bytes.is_empty() || bytes.len() > INLINE_IMAGE_MAX_BYTES || bytes.len() > budget {
            continue;
        }
        budget -= bytes.len();
        let data_url = format!(
            "data:image/{subtype};base64,{}",
            BASE64_STANDARD.encode(bytes.as_ref())
        );
        replacements.push((content_id.to_string(), data_url));
    }

    if replacements.is_empty() {
        return html.to_string();
    }

    replace_cid_urls(html, &replacements)
}

/// 将 HTML 中的 `cid:` 引用批量替换为 `data:` URL（IMAP 与 Exchange EWS 共用）
pub(crate) fn replace_cid_urls(html: &str, replacements: &[(String, String)]) -> String {
    let mut output = html.to_string();
    for (content_id, data_url) in replacements {
        output = output.replace(&format!("cid:{content_id}"), data_url);
        output = output.replace(&format!("cid:<{content_id}>"), data_url);
        // 少数客户端会把 Content-ID 中的 @ 做百分号编码
        let encoded = content_id.replace('@', "%40");
        if encoded != *content_id {
            output = output.replace(&format!("cid:{encoded}"), data_url);
        }
    }
    output
}

/// 提取原生纯文本正文（不含由 HTML 转换而来的替身）
fn first_native_text(message: &Message<'_>) -> Option<String> {
    message
        .text_body()
        .filter(|part| matches!(part.kind(), PartKind::Text))
        .filter_map(|part| part.text())
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
}

/// 提取原生 HTML 正文（不含由纯文本转换而来的替身）
fn first_native_html(message: &Message<'_>) -> Option<String> {
    message
        .html_body()
        .filter(|part| matches!(part.kind(), PartKind::Html))
        .filter_map(|part| part.text())
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
}

/// 构造列表摘要：优先解析器给出的纯文本（含 HTML 转换结果），否则剥离 HTML 标签
fn build_snippet(message: &Message<'_>) -> String {
    let source = message
        .text_bodies()
        .find(|body| !body.trim().is_empty())
        .map(|body| body.into_owned())
        .or_else(|| first_native_html(message).map(|html| strip_html_tags(&html)))
        .unwrap_or_default();
    truncate_chars(&normalize_whitespace(&source), SNIPPET_MAX_CHARS)
}

/// 将 HTML 片段粗粒度剥离为纯文本（仅用于列表摘要，不参与正文渲染）
pub(crate) fn strip_html_tags(html: &str) -> String {
    let mut output = String::with_capacity(html.len());
    let mut inside_tag = false;
    for ch in html.chars() {
        match ch {
            '<' => inside_tag = true,
            '>' => {
                inside_tag = false;
                output.push(' ');
            }
            _ if !inside_tag => output.push(ch),
            _ => {}
        }
    }
    output
        .replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
}

/// 压缩空白字符为单空格（摘要与标题展示前统一整形）
pub(crate) fn normalize_whitespace(value: &str) -> String {
    value.split_whitespace().collect::<Vec<&str>>().join(" ")
}

/// 按字符数截断（避免按字节截断破坏中文）
pub(crate) fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    let mut truncated: String = value.chars().take(max_chars).collect();
    truncated.push('…');
    truncated
}

/// 格式化地址列表为 `姓名 <地址>` 形式并以逗号分隔
fn format_address_list(list: Option<AddressList<'_>>) -> String {
    let Some(list) = list else {
        return String::new();
    };
    let mut parts: Vec<String> = Vec::new();
    for mailbox in list.mailboxes() {
        let name = mailbox.name().unwrap_or("").trim();
        let address = mailbox.address().unwrap_or("").trim();
        match (name.is_empty(), address.is_empty()) {
            (false, false) => parts.push(format!("{name} <{address}>")),
            (false, true) => parts.push(name.to_string()),
            (true, false) => parts.push(address.to_string()),
            (true, true) => {}
        }
    }
    parts.join(", ")
}

/// 将 Unix 秒级时间戳按本机时区格式化为 `YYYY-MM-DD HH:MM` 展示串
pub(crate) fn format_local_timestamp(ts: i64) -> String {
    if let Some(utc) = ChronoDateTime::from_timestamp(ts, 0) {
        return utc
            .with_timezone(&Local)
            .format("%Y-%m-%d %H:%M")
            .to_string();
    }
    let fallback = DateTime::from_timestamp(ts);
    format!(
        "{:04}-{:02}-{:02} {:02}:{:02}",
        fallback.year, fallback.month, fallback.day, fallback.hour, fallback.minute
    )
}

/// 读取当前本地时间戳与其展示串（邮件缺失 Date 头且无 INTERNALDATE 时的兜底）
fn current_timestamp() -> (i64, String) {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    (now, format_local_timestamp(now))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mail::presets::CLIENT_ID_NAME;

    /// 构造一封 UTF-8 编码的 multipart/alternative 邮件（纯文本 + HTML 双正文）
    fn multipart_fixture() -> Vec<u8> {
        let raw = "From: =?UTF-8?B?5byg5LiJ?= <zhangsan@example.com>\r\n\
To: 李四 <lisi@example.com>\r\n\
Cc: 王五 <ww@example.com>\r\n\
Subject: =?UTF-8?B?5rWL6K+V6YKu5Lu2?=\r\n\
Date: Tue, 02 Dec 2026 16:45:00 +0800\r\n\
Message-ID: <abc123@example.com>\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/alternative; boundary=\"BOUND-1\"\r\n\
\r\n\
--BOUND-1\r\n\
Content-Type: text/plain; charset=utf-8\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
6L+Z5piv57qv5paH5pys5q2j5paH44CCDQrnrKzkuozooYzlhoXlrrnjgII=\r\n\
--BOUND-1\r\n\
Content-Type: text/html; charset=utf-8\r\n\
Content-Transfer-Encoding: base64\r\n\
\r\n\
PGh0bWw+PGJvZHk+PHA+SFRNTCDmraPmlofmrrXokL08L3A+PC9ib2R5PjwvaHRtbD4=\r\n\
--BOUND-1--\r\n";
        raw.as_bytes().to_vec()
    }

    #[test]
    fn rfc2971_id_handshake_targets_tencent_and_netease_presets() {
        // 腾讯 QQ 与网易 163 均广告 ID 能力，登录后声明身份；Gmail/Exchange 不发送
        assert!(preset_for("163").send_imap_id);
        assert!(preset_for("qq").send_imap_id);
        assert!(!preset_for("gmail").send_imap_id);
        assert!(!preset_for("enterprise").send_imap_id);

        let command = build_imap_id_command();
        assert!(command.starts_with("ID (\"name\" \""));
        assert!(command.contains(CLIENT_ID_NAME));
    }

    #[test]
    fn tls_connector_excludes_ssl3_and_allows_legacy_tls10_servers() {
        // native-tls 默认掩码含 SSLv3，Windows 11 上会被 SChannel 以
        // SEC_E_ALGORITHM_MISMATCH 直接拒绝，因此最低版本必须是 TLS 1.0
        assert!(matches!(min_tls_protocol(), Protocol::Tlsv10));
        assert!(build_tls_connector().is_ok());
    }

    #[test]
    fn xoauth2_payload_matches_sasl_initial_response_layout() {
        let payload = xoauth2_payload("user@gmail.com", "ya29.token-value");
        assert_eq!(
            payload,
            b"user=user@gmail.com\x01auth=Bearer ya29.token-value\x01\x01".to_vec()
        );

        let authenticator = Xoauth2Authenticator::new("user@gmail.com", "ya29.token-value");
        // 服务端挑战内容不影响客户端固定返回的初始响应
        assert_eq!(authenticator.process(b""), payload);
        assert_eq!(authenticator.process(b"challenge"), payload);
    }

    #[test]
    fn sasl_plain_payload_matches_rfc4616_layout() {
        let payload = sasl_plain_payload("103955@example.com", "mail-password");
        assert_eq!(payload, b"\x00103955@example.com\x00mail-password".to_vec());

        let authenticator = PlainAuthenticator::new("103955@example.com", "mail-password");
        assert_eq!(authenticator.process(b""), payload);
        assert_eq!(authenticator.process(b"challenge"), payload);
    }

    #[test]
    fn classifies_auth_rejection_errors_for_plain_fallback() {
        // 服务端 NO / BAD 才算拒绝凭据，值得换 PLAIN 重试
        assert!(is_auth_rejection(&imap::Error::No(
            "LOGIN failed.".to_string()
        )));
        assert!(is_auth_rejection(&imap::Error::Bad(
            "unknown command".to_string()
        )));
        // 网络中断与 TLS 失败不应重复消耗连接
        assert!(!is_auth_rejection(&imap::Error::ConnectionLost));
        assert!(!is_auth_rejection(&imap::Error::Io(std::io::Error::other(
            "connection reset"
        ))));
    }

    #[test]
    fn imap_auth_debug_output_is_redacted() {
        let password_auth = ImapAuth::password("S3cr3t-IMAP-code");
        let plain_auth = ImapAuth::plain("S3cr3t-IMAP-code");
        let oauth_auth = ImapAuth::oauth2("ya29.secret-access-token");
        let password_debug = format!("{password_auth:?}");
        let plain_debug = format!("{plain_auth:?}");
        let oauth_debug = format!("{oauth_auth:?}");
        assert!(!password_debug.contains("S3cr3t-IMAP-code"));
        assert!(!plain_debug.contains("S3cr3t-IMAP-code"));
        assert!(!oauth_debug.contains("ya29.secret-access-token"));
        assert!(password_debug.contains("<REDACTED>"));
        assert!(plain_debug.contains("<REDACTED>"));
        assert!(oauth_debug.contains("<REDACTED>"));
    }

    #[test]
    fn parses_multipart_message_with_chinese_headers_and_dual_bodies() {
        let raw = multipart_fixture();
        let parsed = parse_raw_message(42, &raw, true);

        assert_eq!(parsed.uid, 42);
        assert_eq!(parsed.subject, "测试邮件");
        assert_eq!(parsed.sender, "张三 <zhangsan@example.com>");
        assert_eq!(parsed.recipients, "李四 <lisi@example.com>");
        assert_eq!(parsed.cc, "王五 <ww@example.com>");
        // mail-parser 返回的 Message-ID 已剥离尖括号
        assert_eq!(parsed.message_id.as_deref(), Some("abc123@example.com"));
        assert!(parsed.seen);
        // 2026-12-02 16:45:00 +0800 => 2026-12-02 08:45:00 UTC（展示串应随本机时区格式化）
        assert_eq!(parsed.date_ts, 1_796_201_100);
        assert_eq!(parsed.date_display, format_local_timestamp(parsed.date_ts));
        assert!(parsed.snippet.contains("这是纯文本正文"));
        assert!(!parsed.snippet.contains("<p>"));

        let body = parse_body(&raw);
        assert!(body
            .text
            .as_deref()
            .unwrap_or_default()
            .contains("第二行内容"));
        assert!(body
            .html
            .as_deref()
            .unwrap_or_default()
            .contains("<p>HTML 正文段落</p>"));
        assert!(!body.is_empty());
    }

    #[test]
    fn decodes_gbk_encoded_plain_text_body() {
        // 中文测试 的 GBK 编码字节：D6 D0 CE C4 B2 E2 CA D4
        let raw = b"From: user@example.com\r\n\
Subject: gbk body\r\n\
Date: Tue, 02 Dec 2026 10:00:00 +0800\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/plain; charset=gbk\r\n\
Content-Transfer-Encoding: 8bit\r\n\
\r\n\
\xD6\xD0\xCE\xC4\xB2\xE2\xCA\xD4\r\n"
            .to_vec();

        let body = parse_body(&raw);
        assert_eq!(
            body.text.as_deref().map(str::trim),
            Some("中文测试"),
            "GBK 正文必须按 charset 正确解码为 UTF-8"
        );
        assert!(body.html.is_none());

        let parsed = parse_raw_message(7, &raw, false);
        assert_eq!(parsed.snippet, "中文测试");
    }

    #[test]
    fn html_only_message_snippet_strips_markup_and_truncates() {
        let long_text = "内容".repeat(120);
        let raw = format!(
            "From: notify@example.com\r\n\
Subject: html only\r\n\
MIME-Version: 1.0\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><body><p>{long_text}</p></body></html>\r\n"
        );

        let parsed = parse_raw_message(9, raw.as_bytes(), false);
        assert!(!parsed.snippet.contains('<'));
        assert!(!parsed.snippet.contains("内容</p>"));
        assert!(parsed.snippet.starts_with("内容"));
        assert!(parsed.snippet.chars().count() <= SNIPPET_MAX_CHARS + 1);
    }

    #[test]
    fn resolves_inline_cid_images_into_data_urls() {
        // 1x1 透明 PNG（base64）
        let png_b64 =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let raw = format!(
            "From: notice@example.com\r\n\
Subject: 内嵌图片\r\n\
MIME-Version: 1.0\r\n\
Content-Type: multipart/related; boundary=\"REL-1\"\r\n\
\r\n\
--REL-1\r\n\
Content-Type: text/html; charset=utf-8\r\n\
\r\n\
<html><body><p>提交流程</p><img src=\"cid:logo1@local\"><img src=\"cid:missing@local\"></body></html>\r\n\
--REL-1\r\n\
Content-Type: image/png; name=\"logo.png\"\r\n\
Content-Transfer-Encoding: base64\r\n\
Content-ID: <logo1@local>\r\n\
\r\n\
{png_b64}\r\n\
--REL-1--\r\n"
        );

        let body = parse_body(raw.as_bytes());
        let html = body.html.as_deref().expect("HTML 正文应存在");
        assert!(html.contains("data:image/png;base64,"));
        assert!(html.contains(png_b64));
        // 已解析的内嵌图片引用必须被替换，未命中 cid 原样保留
        assert!(!html.contains("cid:logo1@local"));
        assert!(html.contains("cid:missing@local"));
        assert!(html.contains("提交流程"));
    }

    #[test]
    fn malformed_message_falls_back_to_placeholder_subject() {
        let parsed = parse_raw_message(3, b"\x00\x01 not a mail", false);
        assert_eq!(parsed.subject, EMPTY_SUBJECT);
        assert!(!parsed.seen);
        assert!(!parsed.date_display.is_empty());
    }

    #[test]
    fn normalizes_whitespace_and_truncates_by_chars() {
        assert_eq!(
            normalize_whitespace("  第一行\r\n\t第二行  "),
            "第一行 第二行"
        );
        assert_eq!(truncate_chars("中文", 10), "中文");
        assert_eq!(truncate_chars("中文字符", 3), "中文字…");
    }

    #[test]
    fn separates_inline_cid_images_from_standalone_attachments() {
        let png_b64 =
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        let pdf_bytes = b"%PDF-1.4\nfake-pdf-content";
        let built = crate::mail::mime::build(&crate::mail::mime::OutgoingMessage {
            from: "sender@example.com".to_string(),
            from_name: "发件人".to_string(),
            to: vec!["rcpt@example.com".to_string()],
            subject: "带内嵌图与附件".to_string(),
            body_html: "<p>正文</p><img src=\"cid:sig1@deck-pane\">".to_string(),
            inline_images: vec![crate::mail::mime::InlineImage {
                content_id: "sig1@deck-pane".to_string(),
                mime: "image/png".to_string(),
                data: BASE64_STANDARD.decode(png_b64).unwrap(),
            }],
            attachments: vec![crate::mail::mime::Attachment {
                name: "需求说明书.pdf".to_string(),
                mime: "application/pdf".to_string(),
                data: pdf_bytes.to_vec(),
            }],
            ..Default::default()
        })
        .unwrap();

        let body = parse_body(&built);
        assert!(body
            .html
            .as_deref()
            .unwrap()
            .contains("data:image/png;base64,"));
        assert_eq!(body.attachments.len(), 1);
        assert_eq!(body.attachments[0].name, "需求说明书.pdf");
        assert_eq!(body.attachments[0].mime, "application/pdf");
        assert_eq!(body.attachments[0].size, pdf_bytes.len());

        let payloads = parse_attachments(&built);
        assert_eq!(payloads.len(), 1);
        assert_eq!(payloads[0].name, "需求说明书.pdf");
        assert!(!payloads[0].too_large);
        assert_eq!(
            BASE64_STANDARD.decode(&payloads[0].data_base64).unwrap(),
            pdf_bytes
        );
    }

    #[test]
    fn imap_id_untagged_response_does_not_desync_next_command_tag() {
        use std::io::BufRead;
        use std::io::BufReader;
        use std::net::TcpListener;
        use std::thread;

        // 模拟 QQ / 163 服务器：收到 a2 ID 后先返回 `* ID (...)` 再返回 `a2 OK`，
        // 随后处理 `a3 SELECT INBOX`，验证不会因残留 `a2` 触发 `assert_eq!(b"a2", b"a3")` panic。
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = thread::spawn(move || {
            let (sock, _) = listener.accept().unwrap();
            let mut writer = sock.try_clone().unwrap();
            let mut reader = BufReader::new(sock);

            writer
                .write_all(b"* OK [CAPABILITY IMAP4rev1 ID] QQMail IMAP Server ready\r\n")
                .unwrap();
            writer.flush().unwrap();

            let mut line = String::new();
            // a1 LOGIN
            line.clear();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("a1 LOGIN "));
            writer.write_all(b"a1 OK Success login ok\r\n").unwrap();
            writer.flush().unwrap();

            // a2 ID -> 返回不被 imap-proto 识别的 `* ID (...)` + `a2 OK`
            line.clear();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("a2 ID ("));
            writer
                .write_all(
                    b"* ID (\"name\" \"QQMail\" \"version\" \"1.0\")\r\na2 OK ID completed\r\n",
                )
                .unwrap();
            writer.flush().unwrap();

            // a3 SELECT INBOX
            line.clear();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("a3 SELECT "));
            writer
                .write_all(b"* 12 EXISTS\r\na3 OK [READ-WRITE] SELECT completed\r\n")
                .unwrap();
            writer.flush().unwrap();

            // a4 LOGOUT
            line.clear();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with("a4 LOGOUT"));
            writer
                .write_all(b"* BYE QQMail\r\na4 OK LOGOUT completed\r\n")
                .unwrap();
            writer.flush().unwrap();
        });

        let tcp = TcpStream::connect(("127.0.0.1", port)).unwrap();
        let id_filter = Arc::new(AtomicBool::new(false));
        let client = Client::new(ImapStream::new(tcp, Arc::clone(&id_filter)));
        let target = ImapTarget {
            provider: "qq".to_string(),
            email: "demo@qq.com".to_string(),
            username: "demo@qq.com".to_string(),
            host: "127.0.0.1".to_string(),
            port,
            tls_mode: TlsMode::Ssl,
        };

        let exists = run_session_on(
            client,
            &id_filter,
            false,
            &target,
            &ImapAuth::password("auth-code-16"),
            &|session| {
                let mailbox = session
                    .select("INBOX")
                    .map_err(|err| format!("打开收件箱失败: {err}"))?;
                Ok(mailbox.exists)
            },
        )
        .expect("QQ ID 握手后 SELECT INBOX 必须顺利完成且不得 panic");

        assert_eq!(exists, 12);
        assert!(!id_filter.load(Ordering::Acquire));
        server.join().unwrap();
    }

    #[test]
    fn starttls_line_parser_handles_mixed_case_utf8_and_fake_tags_safely() {
        assert!(is_imap_ok_greeting("* Ok IMAP4rev1 ready\r\n"));
        assert!(is_imap_ok_greeting("  * OK ready"));
        assert!(!is_imap_ok_greeting("* BYE unavailable"));
        assert!(!is_imap_ok_greeting("中文非ASCII乱码响应"));

        assert_eq!(
            classify_starttls_line("* CAPABILITY IMAP4rev1 STARTTLS"),
            StartTlsLine::Untagged
        );
        assert_eq!(
            classify_starttls_line("a0 OK Begin TLS negotiation"),
            StartTlsLine::Ok
        );
        assert_eq!(classify_starttls_line("A0 ok"), StartTlsLine::Ok);
        assert_eq!(
            classify_starttls_line("a0 BAD STARTTLS not supported"),
            StartTlsLine::Rejected
        );
        // 非精确 tag 与多字节 UTF-8 均不得误判或 panic
        assert_eq!(
            classify_starttls_line("a00 OK fake tag"),
            StartTlsLine::Unexpected
        );
        assert_eq!(
            classify_starttls_line("中文响应用于校验UTF8切片安全"),
            StartTlsLine::Unexpected
        );
        // continuation 行应视为非结束行，不提前关闭 ID 过滤
        assert!(is_untagged_line(b"+ continue\r\n"));
        assert!(!is_untagged_line(b"a2 OK ID completed\r\n"));
    }

    #[test]
    fn converts_non_local_timezone_headers_to_local_display_and_prefers_internal_date() {
        let utc_raw = b"From: bot@github.com\r\n\
Subject: UTC mail\r\n\
Date: Wed, 16 Dec 2026 06:00:00 +0000\r\n\
\r\n\
hello\r\n";
        let pdt_raw = b"From: bot@github.com\r\n\
Subject: PST mail\r\n\
Date: Tue, 15 Dec 2026 22:00:00 -0800\r\n\
\r\n\
hello\r\n";
        let utc_parsed = parse_raw_message(1, utc_raw, false);
        let pst_parsed = parse_raw_message(2, pdt_raw, false);

        // 同一时刻不同时区头必须算出相同时间戳与相同的本机时区展示串
        assert_eq!(utc_parsed.date_ts, pst_parsed.date_ts);
        assert_eq!(
            utc_parsed.date_display,
            format_local_timestamp(utc_parsed.date_ts)
        );
        assert_eq!(utc_parsed.date_display, pst_parsed.date_display);

        // 带 CST 歧义或伪造未来年份的邮件头，传入服务器 INTERNALDATE 后必须以 INTERNALDATE 为准
        let future_cst_raw = b"From: legacy@example.cn\r\n\
Subject: CST mail\r\n\
Date: Wed, 16 Dec 2099 14:00:00 CST\r\n\
\r\n\
body\r\n";
        let server_ts = utc_parsed.date_ts;
        let corrected =
            parse_raw_message_with_internal_date(3, future_cst_raw, false, Some(server_ts));
        assert_eq!(corrected.date_ts, server_ts);
        assert_eq!(corrected.date_display, format_local_timestamp(server_ts));
    }

    #[test]
    fn sends_imap_id_for_chinese_enterprise_mail_hosts() {
        let make_target = |provider: &str, host: &str| ImapTarget {
            provider: provider.to_string(),
            email: "a@corp.com".to_string(),
            username: "a@corp.com".to_string(),
            host: host.to_string(),
            port: 993,
            tls_mode: TlsMode::Ssl,
        };
        assert!(should_send_imap_id(&make_target(
            "enterprise",
            "imap.qiye.163.com"
        )));
        assert!(should_send_imap_id(&make_target(
            "enterprise",
            "imap.exmail.qq.com"
        )));
        assert!(!should_send_imap_id(&make_target(
            "enterprise",
            "mail.corp.internal"
        )));
    }

    #[test]
    fn imap_header_fallback_skips_io_errors_and_detects_truncated_headers() {
        assert!(should_fallback_to_header_fetch(&imap::Error::Bad(
            "partial fetch unsupported".to_string()
        )));
        assert!(should_fallback_to_header_fetch(&imap::Error::No(
            "cannot fetch partial".to_string()
        )));
        assert!(!should_fallback_to_header_fetch(
            &imap::Error::ConnectionLost
        ));
        assert!(!should_fallback_to_header_fetch(&imap::Error::Io(
            std::io::Error::new(std::io::ErrorKind::TimedOut, "timed out")
        )));

        assert!(has_header_body_separator(b"Subject: hi\r\n\r\nbody"));
        assert!(has_header_body_separator(b"Subject: hi\n\nbody"));
        assert!(!has_header_body_separator(
            b"Received: from a\r\nReceived: from b\r\nX-Huge: 12345"
        ));
    }

    #[test]
    fn extract_single_attachment_verifies_name_before_trusting_index() {
        let raw = concat!(
            "From: a@example.com\r\n",
            "To: b@example.com\r\n",
            "Subject: att\r\n",
            "MIME-Version: 1.0\r\n",
            "Content-Type: multipart/mixed; boundary=\"bnd\"\r\n\r\n",
            "--bnd\r\n",
            "Content-Type: text/plain\r\n\r\nhi\r\n",
            "--bnd\r\n",
            "Content-Type: application/octet-stream\r\n",
            "Content-Disposition: attachment; filename=\"first.bin\"\r\n\r\n",
            "FIRST\r\n",
            "--bnd\r\n",
            "Content-Type: application/octet-stream\r\n",
            "Content-Disposition: attachment; filename=\"second.bin\"\r\n\r\n",
            "SECOND\r\n",
            "--bnd--\r\n"
        )
        .as_bytes();

        // 传入过期索引 imap-0 但目标名称是 second.bin：应回退按名称命中 second.bin 而非下错 first.bin
        let att = extract_single_attachment(raw, Some("imap-0"), "second.bin", Some(6)).unwrap();
        assert_eq!(att.name, "second.bin");
        assert_eq!(att.data, b"SECOND");
    }
}
