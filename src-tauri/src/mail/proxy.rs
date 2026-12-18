// 邮件 TCP 代理隧道模块：为 IMAP / SMTP 提供自动代理适配（HTTP CONNECT 与 SOCKS5）。
//
// 国内环境访问 Gmail 等境外邮件服务器时，浏览器和 reqwest 会自动走系统/环境代理，
// 但原生 TcpStream 不会。本模块按以下顺序探测代理：
// 1. 环境变量 HTTPS_PROXY / https_proxy / ALL_PROXY / all_proxy（尊重 NO_PROXY）
// 2. Windows 系统代理注册表（HKCU\...\Internet Settings 的 ProxyEnable / ProxyServer / ProxyOverride）
// 若代理不可达（如代理软件异常退出残留注册表），自动回退直连，避免影响 QQ/163/企业内网邮箱。

use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;
use base64::Engine;
use native_tls::TlsConnector;
use native_tls::TlsStream;
use std::io::ErrorKind;
use std::io::Read;
use std::io::Write;
use std::net::IpAddr;
use std::net::Ipv6Addr;
use std::net::TcpStream;
use std::net::ToSocketAddrs;
use std::time::Duration;
use std::time::Instant;

/// 代理协议类型
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProxyKind {
    /// HTTP CONNECT 隧道（Clash / v2rayN / 企业 HTTP 代理最常见）
    HttpConnect,
    /// SOCKS5 隧道（支持 ATYP=0x03 远端域名解析，避免本地 DNS 污染）
    Socks5,
}

/// 解析后的代理端点（含可选基础认证，Debug 强制脱敏）
#[derive(Clone, PartialEq, Eq)]
pub struct ProxyEndpoint {
    pub kind: ProxyKind,
    pub host: String,
    pub port: u16,
    pub username: Option<String>,
    pub password: Option<String>,
}

impl std::fmt::Debug for ProxyEndpoint {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("ProxyEndpoint")
            .field("kind", &self.kind)
            .field("host", &self.host)
            .field("port", &self.port)
            .field("username", &self.username)
            .field(
                "password",
                &if self.password.is_some() {
                    "<REDACTED>"
                } else {
                    "None"
                },
            )
            .finish()
    }
}

/// 建立到目标邮件服务器的 TCP 连接：优先自动适配系统/环境代理，代理不可达时回退直连
pub fn connect_tcp(
    host: &str,
    port: u16,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<TcpStream, String> {
    if let Some(proxy) = detect_proxy_for_host(host) {
        match connect_via_proxy(&proxy, host, port, connect_timeout, io_timeout) {
            Ok(stream) => return Ok(stream),
            Err(proxy_err) => {
                // 代理不可用时优雅降级为直连，防止残留系统代理破坏 QQ/163/内网邮箱
                if let Ok(direct) = connect_direct(host, port, connect_timeout, io_timeout) {
                    return Ok(direct);
                }
                return Err(format!(
                    "通过代理 {}:{} 连接 {host}:{port} 失败（{proxy_err}），且直连也失败",
                    proxy.host, proxy.port
                ));
            }
        }
    }
    connect_direct(host, port, connect_timeout, io_timeout)
}

/// TLS 建连失败分类：区分底层 TCP 连通性失败与 TLS 握手失败（便于上层精准提示）
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TlsConnectError {
    Tcp(String),
    Tls(String),
}

/// 判断 TLS 握手错误是否属于「底层连接中断/超时」（如代理节点乐观回 200 后封禁邮件端口），
/// 与证书校验失败（域名不匹配、不可信根证书、过期证书等）区分开来。
fn is_tls_transport_drop_message(message: &str) -> bool {
    let lowered = message.to_ascii_lowercase();
    let is_cert_error = lowered.contains("cert")
        || lowered.contains("hostname")
        || lowered.contains("subject name")
        || lowered.contains("trust")
        || lowered.contains("expired")
        || lowered.contains("revoked")
        || lowered.contains("authority")
        || message.contains("-2146762481")
        || message.contains("证书")
        || message.contains("不匹配");
    if is_cert_error {
        return false;
    }
    lowered.contains("eof")
        || lowered.contains("reset")
        || lowered.contains("aborted")
        || lowered.contains("broken pipe")
        || lowered.contains("timed out")
        || lowered.contains("timeout")
        || lowered.contains("forcibly closed")
        || lowered.contains("connection closed")
        || lowered.contains("10054")
        || lowered.contains("10053")
        || lowered.contains("10060")
        || message.contains("强迫关闭")
        || message.contains("中止了")
}

/// 建立到目标邮件服务器的 TLS 连接：
/// 优先适配系统/环境代理；
/// - 代理/TCP 建连失败，或代理隧道建立后在 TLS 握手阶段出现底层断连（如节点封禁 993/465 导致 EOF）时，
///   自动回退直连并重试 TLS 握手；
/// - 若代理隧道已通且 TLS 阶段报证书/协议校验失败，则直接返回 `TlsConnectError::Tls`，
///   不再盲目回退直连（避免误报「代理未放行端口」及双倍超时）。
pub fn connect_tls(
    host: &str,
    port: u16,
    connect_timeout: Duration,
    io_timeout: Duration,
    connector: &TlsConnector,
) -> Result<TlsStream<TcpStream>, TlsConnectError> {
    if let Some(proxy) = detect_proxy_for_host(host) {
        match connect_via_proxy(&proxy, host, port, connect_timeout, io_timeout) {
            Ok(tcp) => match connector.connect(host, tcp) {
                Ok(tls) => return Ok(tls),
                Err(tls_err) => {
                    let tls_msg = tls_err.to_string();
                    if !is_tls_transport_drop_message(&tls_msg) {
                        // 代理隧道已通，属于目标服务器真实 TLS 证书/协议错误，直接返回 Tls 分类
                        return Err(TlsConnectError::Tls(tls_msg));
                    }
                    // 代理乐观回 200 后在 TLS 阶段断连（常见于节点封禁 993/465）：回退直连验证
                    match connect_direct(host, port, connect_timeout, io_timeout) {
                        Ok(direct_tcp) => {
                            return connector
                                .connect(host, direct_tcp)
                                .map_err(|err| TlsConnectError::Tls(err.to_string()));
                        }
                        Err(_) => {
                            return Err(TlsConnectError::Tcp(format!(
                                "通过代理 {}:{} 握手 {host}:{port} 中断（{tls_msg}），且直连也失败；请检查代理节点是否放行 {port} 端口",
                                proxy.host, proxy.port
                            )));
                        }
                    }
                }
            },
            Err(proxy_err) => {
                // 代理不可达或拒绝隧道：回退直连；直连成功但 TLS 失败则返回 Tls 错误，直连也失败返回 Tcp 错误
                match connect_direct(host, port, connect_timeout, io_timeout) {
                    Ok(direct_tcp) => {
                        return connector
                            .connect(host, direct_tcp)
                            .map_err(|err| TlsConnectError::Tls(err.to_string()));
                    }
                    Err(_) => {
                        return Err(TlsConnectError::Tcp(format!(
                            "通过代理 {}:{} 连接 {host}:{port} 失败（{proxy_err}），且直连也失败",
                            proxy.host, proxy.port
                        )));
                    }
                }
            }
        }
    }

    let tcp =
        connect_direct(host, port, connect_timeout, io_timeout).map_err(TlsConnectError::Tcp)?;
    connector
        .connect(host, tcp)
        .map_err(|err| TlsConnectError::Tls(err.to_string()))
}

/// 直连目标 TCP 端口（在总 `connect_timeout` 预算内尝试解析出的地址，兼容 IPv4/IPv6 双栈）
fn connect_direct(
    host: &str,
    port: u16,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<TcpStream, String> {
    let mut addrs: Vec<_> = (host, port)
        .to_socket_addrs()
        .map_err(|err| format!("解析主机 {host}:{port} 失败: {err}"))?
        .collect();
    if addrs.is_empty() {
        return Err(format!("无法解析主机 {host}"));
    }
    // Windows 双栈环境下 DNS 常把 IPv6 排在前面但本地无公网 IPv6 路由，优先尝试 IPv4 降低首连等待
    addrs.sort_by_key(|addr| if addr.is_ipv4() { 0u8 } else { 1u8 });

    let deadline = Instant::now() + connect_timeout;
    let mut last_err = None;
    for (idx, addr) in addrs.iter().enumerate() {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        // 多地址均分当前剩余预算（单地址保底 1 秒），避免首个不可达 IP 吃满全部超时
        let left_count = (addrs.len() - idx) as u32;
        let per_attempt = (remaining / left_count)
            .max(Duration::from_secs(1))
            .min(remaining);
        match TcpStream::connect_timeout(addr, per_attempt) {
            Ok(stream) => {
                configure_timeouts(&stream, io_timeout)?;
                return Ok(stream);
            }
            Err(err) => last_err = Some(err),
        }
    }
    Err(format!(
        "连接 {host}:{port} 失败: {}",
        last_err
            .map(|err| err.to_string())
            .unwrap_or_else(|| "连接超时或无可用地址".to_string())
    ))
}

/// 统一设置已建立连接的读写超时
fn configure_timeouts(stream: &TcpStream, io_timeout: Duration) -> Result<(), String> {
    stream
        .set_read_timeout(Some(io_timeout))
        .map_err(|err| format!("设置读取超时失败: {err}"))?;
    stream
        .set_write_timeout(Some(io_timeout))
        .map_err(|err| format!("设置写入超时失败: {err}"))?;
    Ok(())
}

/// 探测对指定目标主机应使用的代理端点（本地/私有内网地址与绕过规则一律返回 None）
pub fn detect_proxy_for_host(target_host: &str) -> Option<ProxyEndpoint> {
    detect_proxy_for_host_with_mode(target_host, false)
}

/// 面向 HTTP/HTTPS 客户端的代理探测：
/// 在 Windows 分协议注册表（如 `http=...;socks=...`）下优先按 `https` -> `http` -> `socks` 选取，
/// 避免纯 HTTP 代理可用时被 SOCKS 抢占，同时在仅配置 SOCKS5 时正常回落 `ProxyKind::Socks5`。
pub fn detect_http_proxy(target_host: &str) -> Option<ProxyEndpoint> {
    detect_proxy_for_host_with_mode(target_host, true)
}

fn detect_proxy_for_host_with_mode(
    target_host: &str,
    prefer_http_over_socks: bool,
) -> Option<ProxyEndpoint> {
    let no_proxy = std::env::var("NO_PROXY")
        .or_else(|_| std::env::var("no_proxy"))
        .unwrap_or_default();
    let env_values: Vec<String> = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]
        .into_iter()
        .filter_map(|var| std::env::var(var).ok())
        .collect();
    resolve_proxy_endpoint(target_host, &no_proxy, &env_values, || {
        detect_windows_system_proxy_with_mode(target_host, prefer_http_over_socks)
    })
}

/// 纯函数版代理解析，便于无副作用单测：本地地址与 `NO_PROXY` 命中时直接返回 None（不回落系统代理）
fn resolve_proxy_endpoint<F>(
    target_host: &str,
    no_proxy: &str,
    env_candidates: &[String],
    system_proxy: F,
) -> Option<ProxyEndpoint>
where
    F: FnOnce() -> Option<ProxyEndpoint>,
{
    if is_local_or_private_host(target_host) {
        return None;
    }

    // 显式命中 NO_PROXY 时直接走直连，不再回落 Windows 系统代理
    if matches_bypass_list(target_host, no_proxy) {
        return None;
    }

    // 1. 环境变量优先（与 reqwest / curl 习惯一致）
    for raw in env_candidates {
        if let Some(endpoint) = parse_proxy_url(raw) {
            return Some(endpoint);
        }
    }

    // 2. Windows 系统代理注册表
    system_proxy()
}

/// 判断主机是否属于本地回环或私有内网地址（绝不送往公网代理）
pub fn is_local_or_private_host(host: &str) -> bool {
    let trimmed = host.trim().trim_matches(|ch| ch == '[' || ch == ']');
    let lowered = trimmed.to_ascii_lowercase();
    if lowered.is_empty()
        || lowered == "localhost"
        || lowered.ends_with(".local")
        || lowered.ends_with(".localhost")
    {
        return true;
    }
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => {
                v4.is_loopback() || v4.is_private() || v4.is_link_local() || v4.is_unspecified()
            }
            IpAddr::V6(v6) => {
                let seg0 = v6.segments()[0];
                v6.is_loopback()
                    || v6.is_unspecified()
                    // ULA (fc00::/7) 与链路本地地址 (fe80::/10)
                    || (seg0 & 0xfe00) == 0xfc00
                    || (seg0 & 0xffc0) == 0xfe80
            }
        };
    }
    false
}

/// 剥离绕过规则中的端口，同时完整保留 IPv6 字面量（如 `[::1]:8080` 或 `::1`）
fn strip_bypass_rule_port(rule: &str) -> &str {
    if let Some(rest) = rule.strip_prefix('[') {
        if let Some((v6_host, _)) = rest.split_once(']') {
            return v6_host.trim();
        }
    }
    // 裸 IPv6 地址包含多个冒号，不得按冒号截断
    if rule.matches(':').count() > 1 {
        return rule.trim();
    }
    rule.split(':').next().unwrap_or(rule).trim()
}

/// 判断目标主机是否命中代理绕过规则列表（兼容逗号/分号分隔、IPv6 与 Windows `<local>` 通配）
pub fn matches_bypass_list(target_host: &str, raw_rules: &str) -> bool {
    let host = target_host
        .trim()
        .trim_matches(|ch| ch == '[' || ch == ']')
        .to_ascii_lowercase();
    if host.is_empty() || raw_rules.trim().is_empty() {
        return false;
    }
    for token in raw_rules.split([',', ';']) {
        let rule = token.trim().to_ascii_lowercase();
        if rule.is_empty() {
            continue;
        }
        if rule == "*" {
            return true;
        }
        if rule == "<local>" {
            if !host.contains('.') {
                return true;
            }
            continue;
        }
        let rule_host = strip_bypass_rule_port(&rule);
        if rule_host.is_empty() {
            continue;
        }
        if rule_host.contains('*') {
            if wildcard_match(rule_host, &host) {
                return true;
            }
        } else if let Some(suffix) = rule_host.strip_prefix('.') {
            if host == suffix || host.ends_with(rule_host) {
                return true;
            }
        } else if host == rule_host || host.ends_with(&format!(".{rule_host}")) {
            return true;
        }
    }
    false
}

/// 轻量通配符匹配（仅支持 `*` 匹配任意字符序列）
fn wildcard_match(pattern: &str, text: &str) -> bool {
    let parts: Vec<&str> = pattern.split('*').collect();
    if parts.len() == 1 {
        return pattern == text;
    }
    let mut rest = text;
    if !parts[0].is_empty() {
        let Some(after) = rest.strip_prefix(parts[0]) else {
            return false;
        };
        rest = after;
    }
    let last_index = parts.len() - 1;
    for part in &parts[1..last_index] {
        if part.is_empty() {
            continue;
        }
        let Some(pos) = rest.find(part) else {
            return false;
        };
        rest = &rest[pos + part.len()..];
    }
    if !parts[last_index].is_empty() {
        rest.ends_with(parts[last_index])
    } else {
        true
    }
}

/// 轻量 URL 百分号解码（用于解析代理 URL 凭据中编码后的 `@` / `:` 等字符）
fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// 解析代理 URL 或 `host:port`（支持 `http://`、`socks5://`、`socks5h://`、`socks://`）
///
/// 注意：显式 `https://` 代理需要客户端与代理服务器先做 TLS 握手，本模块暂不支持 TLS-to-proxy，
/// 直接拒绝以免将 `Proxy-Authorization` 明文发送给 HTTPS 代理。
pub fn parse_proxy_url(raw: &str) -> Option<ProxyEndpoint> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let (kind, rest) = if let Some(rest) = trimmed.strip_prefix("http://") {
        (ProxyKind::HttpConnect, rest)
    } else if let Some(rest) = trimmed
        .strip_prefix("socks5h://")
        .or_else(|| trimmed.strip_prefix("socks5://"))
        .or_else(|| trimmed.strip_prefix("socks://"))
    {
        (ProxyKind::Socks5, rest)
    } else if trimmed.contains("://") {
        // 不支持的代理方案（如 https:// TLS 代理、socks4://）
        return None;
    } else {
        (ProxyKind::HttpConnect, trimmed)
    };

    // 去掉尾部路径
    let authority = rest.split('/').next().unwrap_or(rest).trim();
    if authority.is_empty() {
        return None;
    }

    let (auth_part, host_port) = match authority.rsplit_once('@') {
        Some((auth, hp)) => (Some(auth), hp),
        None => (None, authority),
    };

    let (username, password) = match auth_part {
        Some(auth) => match auth.split_once(':') {
            Some((u, p)) => (Some(percent_decode(u)), Some(percent_decode(p))),
            None => (Some(percent_decode(auth)), None),
        },
        None => (None, None),
    };

    let (host, port_str) = if let Some(rest_v6) = host_port.strip_prefix('[') {
        let (v6_host, after) = rest_v6.split_once(']')?;
        let port_str = after.strip_prefix(':')?;
        (v6_host, port_str)
    } else {
        host_port.rsplit_once(':')?
    };

    let host = host.trim();
    let port = port_str.trim().parse::<u16>().ok()?;
    if host.is_empty() || port == 0 {
        return None;
    }

    Some(ProxyEndpoint {
        kind,
        host: host.to_string(),
        port,
        username,
        password,
    })
}

/// 解析 Windows 注册表 `ProxyServer` 值（面向原始 TCP 隧道：优先 `https` -> `socks` -> `http`）：
/// 支持单值（`127.0.0.1:7890`）以及分协议映射（`http=127.0.0.1:7890;https=127.0.0.1:7890;socks=127.0.0.1:7891`）
pub fn parse_windows_proxy_server(raw: &str) -> Option<ProxyEndpoint> {
    parse_windows_proxy_server_inner(raw, false)
}

/// 解析 Windows 注册表 `ProxyServer` 值（面向 HTTP/HTTPS 客户端：优先 `https` -> `http` -> `socks`）
pub fn parse_windows_http_proxy_server(raw: &str) -> Option<ProxyEndpoint> {
    parse_windows_proxy_server_inner(raw, true)
}

fn parse_windows_proxy_server_inner(
    raw: &str,
    prefer_http_over_socks: bool,
) -> Option<ProxyEndpoint> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return parse_proxy_url(trimmed);
    }

    let mut https_ep = None;
    let mut socks_ep = None;
    let mut http_ep = None;
    for entry in trimmed.split(';') {
        let Some((scheme, value)) = entry.trim().split_once('=') else {
            continue;
        };
        let value = value.trim();
        if value.is_empty() {
            continue;
        }
        match scheme.trim().to_ascii_lowercase().as_str() {
            "https" => https_ep = parse_proxy_url(value),
            "socks" | "socks5" => {
                let candidate = if value.contains("://") {
                    value.to_string()
                } else {
                    format!("socks5://{value}")
                };
                socks_ep = parse_proxy_url(&candidate);
            }
            "http" => http_ep = parse_proxy_url(value),
            _ => {}
        }
    }
    if prefer_http_over_socks {
        https_ep.or(http_ep).or(socks_ep)
    } else {
        https_ep.or(socks_ep).or(http_ep)
    }
}

/// 校验目标主机名无控制字符/空白（防 HTTP 头注入），返回规范化后的纯主机名
fn validate_target_host(target_host: &str) -> Result<&str, String> {
    let host = target_host.trim().trim_matches(|ch| ch == '[' || ch == ']');
    if host.is_empty()
        || host
            .bytes()
            .any(|b| b.is_ascii_control() || b.is_ascii_whitespace())
    {
        return Err("目标主机名包含非法控制字符或空白".to_string());
    }
    Ok(host)
}

/// 格式化 HTTP CONNECT authority（RFC 9110）：裸 IPv6 自动补充方括号
fn format_connect_authority(target_host: &str, target_port: u16) -> Result<String, String> {
    let host = validate_target_host(target_host)?;
    if host.parse::<Ipv6Addr>().is_ok() {
        Ok(format!("[{host}]:{target_port}"))
    } else {
        Ok(format!("{host}:{target_port}"))
    }
}

/// 通过指定代理建立到 `target_host:target_port` 的原始 TCP 隧道
pub fn connect_via_proxy(
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
    connect_timeout: Duration,
    io_timeout: Duration,
) -> Result<TcpStream, String> {
    // 代理握手阶段使用 connect_timeout，避免代理卡死时吃满 60s 读写超时
    let mut stream = connect_direct(&proxy.host, proxy.port, connect_timeout, connect_timeout)?;
    match proxy.kind {
        ProxyKind::HttpConnect => {
            handshake_http_connect(&mut stream, proxy, target_host, target_port)?;
        }
        ProxyKind::Socks5 => {
            handshake_socks5(&mut stream, proxy, target_host, target_port)?;
        }
    }
    configure_timeouts(&stream, io_timeout)?;
    Ok(stream)
}

/// 执行 HTTP CONNECT 隧道握手（RFC 9110 §9.3.6）
fn handshake_http_connect(
    stream: &mut TcpStream,
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
) -> Result<(), String> {
    let authority = format_connect_authority(target_host, target_port)?;
    let mut request = format!(
        "CONNECT {authority} HTTP/1.1\r\nHost: {authority}\r\nProxy-Connection: Keep-Alive\r\n"
    );
    if let Some(user) = proxy.username.as_deref() {
        let pass = proxy.password.as_deref().unwrap_or("");
        let encoded = BASE64_STANDARD.encode(format!("{user}:{pass}"));
        request.push_str(&format!("Proxy-Authorization: Basic {encoded}\r\n"));
    }
    request.push_str("\r\n");

    stream
        .write_all(request.as_bytes())
        .and_then(|_| stream.flush())
        .map_err(|err| format!("发送 HTTP CONNECT 请求失败: {err}"))?;

    // 逐字节读取响应头直到 `\r\n\r\n`，避免过度预读吞掉后续服务器 TLS/SMTP 问候字节
    let mut header_bytes = Vec::with_capacity(256);
    let mut byte = [0u8; 1];
    loop {
        let read = match stream.read(&mut byte) {
            Ok(n) => n,
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(err) => return Err(format!("读取代理响应失败: {err}")),
        };
        if read == 0 {
            return Err("代理服务器在握手阶段提前断开连接".to_string());
        }
        header_bytes.push(byte[0]);
        if header_bytes.ends_with(b"\r\n\r\n") {
            break;
        }
        if header_bytes.len() > 8192 {
            return Err("代理服务器返回过长的 HTTP 响应头".to_string());
        }
    }

    let response = String::from_utf8_lossy(&header_bytes);
    let status_line = response.lines().next().unwrap_or_default();
    let status_code = status_line
        .split_whitespace()
        .nth(1)
        .and_then(|code| code.parse::<u16>().ok())
        .ok_or_else(|| format!("无法解析代理响应状态行: {status_line}"))?;
    if !(200..300).contains(&status_code) {
        return Err(format!("HTTP 代理拒绝隧道请求: {status_line}"));
    }
    Ok(())
}

/// 执行 SOCKS5 隧道握手（RFC 1928 + RFC 1929），使用域名直传（ATYP=0x03）避免 DNS 污染
fn handshake_socks5(
    stream: &mut TcpStream,
    proxy: &ProxyEndpoint,
    target_host: &str,
    target_port: u16,
) -> Result<(), String> {
    let has_auth = proxy.username.is_some();
    if has_auth {
        stream
            .write_all(&[0x05, 0x02, 0x00, 0x02])
            .and_then(|_| stream.flush())
            .map_err(|err| format!("发送 SOCKS5 协商失败: {err}"))?;
    } else {
        stream
            .write_all(&[0x05, 0x01, 0x00])
            .and_then(|_| stream.flush())
            .map_err(|err| format!("发送 SOCKS5 协商失败: {err}"))?;
    }

    let mut method_reply = [0u8; 2];
    stream
        .read_exact(&mut method_reply)
        .map_err(|err| format!("读取 SOCKS5 协商响应失败: {err}"))?;
    if method_reply[0] != 0x05 {
        return Err(format!("SOCKS 协议版本异常: {}", method_reply[0]));
    }
    match method_reply[1] {
        0x00 => {}
        0x02 => {
            let user = proxy.username.as_deref().unwrap_or("");
            let pass = proxy.password.as_deref().unwrap_or("");
            let user_bytes = user.as_bytes();
            let pass_bytes = pass.as_bytes();
            if user_bytes.len() > 255 || pass_bytes.len() > 255 {
                return Err("SOCKS5 认证凭据超出长度限制".to_string());
            }
            let mut auth_buf = Vec::with_capacity(3 + user_bytes.len() + pass_bytes.len());
            auth_buf.push(0x01);
            auth_buf.push(user_bytes.len() as u8);
            auth_buf.extend_from_slice(user_bytes);
            auth_buf.push(pass_bytes.len() as u8);
            auth_buf.extend_from_slice(pass_bytes);
            stream
                .write_all(&auth_buf)
                .and_then(|_| stream.flush())
                .map_err(|err| format!("发送 SOCKS5 认证失败: {err}"))?;
            let mut auth_reply = [0u8; 2];
            stream
                .read_exact(&mut auth_reply)
                .map_err(|err| format!("读取 SOCKS5 认证响应失败: {err}"))?;
            if auth_reply[1] != 0x00 {
                return Err("SOCKS5 代理认证被拒绝".to_string());
            }
        }
        0xff => return Err("SOCKS5 代理没有可接受的认证方式".to_string()),
        other => return Err(format!("SOCKS5 代理选择了不支持的认证方式: {other}")),
    }

    let host = validate_target_host(target_host)?;
    let mut connect_req = Vec::with_capacity(24 + host.len());
    connect_req.extend_from_slice(&[0x05, 0x01, 0x00]);
    match host.parse::<IpAddr>() {
        Ok(IpAddr::V4(v4)) => {
            connect_req.push(0x01);
            connect_req.extend_from_slice(&v4.octets());
        }
        Ok(IpAddr::V6(v6)) => {
            connect_req.push(0x04);
            connect_req.extend_from_slice(&v6.octets());
        }
        Err(_) => {
            let host_bytes = host.as_bytes();
            if host_bytes.len() > 255 {
                return Err("目标主机名长度非法，无法通过 SOCKS5 连接".to_string());
            }
            connect_req.push(0x03);
            connect_req.push(host_bytes.len() as u8);
            connect_req.extend_from_slice(host_bytes);
        }
    }
    connect_req.extend_from_slice(&target_port.to_be_bytes());
    stream
        .write_all(&connect_req)
        .and_then(|_| stream.flush())
        .map_err(|err| format!("发送 SOCKS5 CONNECT 请求失败: {err}"))?;

    let mut head = [0u8; 4];
    stream
        .read_exact(&mut head)
        .map_err(|err| format!("读取 SOCKS5 CONNECT 响应失败: {err}"))?;
    if head[0] != 0x05 || head[1] != 0x00 {
        return Err(format!("SOCKS5 代理建连失败，错误码: 0x{:02x}", head[1]));
    }
    // 消费绑定地址与端口字节，确保流精准停在目标服务器首字节前
    let addr_len = match head[3] {
        0x01 => 4,
        0x04 => 16,
        0x03 => {
            let mut len = [0u8; 1];
            stream
                .read_exact(&mut len)
                .map_err(|err| format!("读取 SOCKS5 绑定域名长度失败: {err}"))?;
            len[0] as usize
        }
        other => return Err(format!("SOCKS5 响应地址类型异常: 0x{other:02x}")),
    };
    let mut discard = vec![0u8; addr_len + 2];
    stream
        .read_exact(&mut discard)
        .map_err(|err| format!("读取 SOCKS5 绑定地址失败: {err}"))?;
    Ok(())
}

/// 读取 Windows 当前用户的系统代理设置（Internet Settings）
#[cfg(windows)]
fn detect_windows_system_proxy_with_mode(
    target_host: &str,
    prefer_http_over_socks: bool,
) -> Option<ProxyEndpoint> {
    use windows::core::PCWSTR;
    use windows::Win32::System::Registry::RegCloseKey;
    use windows::Win32::System::Registry::RegOpenKeyExW;
    use windows::Win32::System::Registry::RegQueryValueExW;
    use windows::Win32::System::Registry::HKEY;
    use windows::Win32::System::Registry::HKEY_CURRENT_USER;
    use windows::Win32::System::Registry::KEY_READ;
    use windows::Win32::System::Registry::REG_DWORD;
    use windows::Win32::System::Registry::REG_SZ;
    use windows::Win32::System::Registry::REG_VALUE_TYPE;

    fn wide(value: &str) -> Vec<u16> {
        value.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_dword(hkey: HKEY, name: &str) -> Option<u32> {
        let name_w = wide(name);
        let mut kind = REG_VALUE_TYPE(0);
        let mut data = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                Some((&mut data as *mut u32).cast::<u8>()),
                Some(&mut size),
            )
        };
        if status.is_ok() && kind == REG_DWORD {
            Some(data)
        } else {
            None
        }
    }

    fn read_string(hkey: HKEY, name: &str) -> Option<String> {
        let name_w = wide(name);
        let mut kind = REG_VALUE_TYPE(0);
        let mut size = 0u32;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                None,
                Some(&mut size),
            )
        };
        if status.is_err() || kind != REG_SZ || size < 2 {
            return None;
        }
        let mut buf = vec![0u16; (size as usize).div_ceil(2)];
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                PCWSTR(name_w.as_ptr()),
                None,
                Some(&mut kind),
                Some(buf.as_mut_ptr().cast::<u8>()),
                Some(&mut size),
            )
        };
        if status.is_err() {
            return None;
        }
        let end = buf.iter().position(|&ch| ch == 0).unwrap_or(buf.len());
        Some(String::from_utf16_lossy(&buf[..end]))
    }

    let subkey = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings");
    let mut hkey = HKEY::default();
    let opened = unsafe {
        RegOpenKeyExW(
            HKEY_CURRENT_USER,
            PCWSTR(subkey.as_ptr()),
            0,
            KEY_READ,
            &mut hkey,
        )
    };
    if opened.is_err() {
        return None;
    }

    let result = (|| {
        if read_dword(hkey, "ProxyEnable") != Some(1) {
            return None;
        }
        if let Some(override_rules) = read_string(hkey, "ProxyOverride") {
            if matches_bypass_list(target_host, &override_rules) {
                return None;
            }
        }
        let server = read_string(hkey, "ProxyServer")?;
        parse_windows_proxy_server_inner(&server, prefer_http_over_socks)
    })();

    unsafe {
        let _ = RegCloseKey(hkey);
    }
    result
}

#[cfg(not(windows))]
fn detect_windows_system_proxy_with_mode(
    _target_host: &str,
    _prefer_http_over_socks: bool,
) -> Option<ProxyEndpoint> {
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;
    use std::thread;

    #[test]
    fn parses_http_socks5_and_windows_proxy_formats() {
        let http = parse_proxy_url("http://127.0.0.1:7890").unwrap();
        assert_eq!(http.kind, ProxyKind::HttpConnect);
        assert_eq!(http.host, "127.0.0.1");
        assert_eq!(http.port, 7890);

        let socks = parse_proxy_url("socks5h://alice:p%40ss%3Aw0rd@127.0.0.1:10808").unwrap();
        assert_eq!(socks.kind, ProxyKind::Socks5);
        assert_eq!(socks.port, 10808);
        assert_eq!(socks.username.as_deref(), Some("alice"));
        assert_eq!(socks.password.as_deref(), Some("p@ss:w0rd"));
        assert!(!format!("{socks:?}").contains("p@ss:w0rd"));

        // 显式 https:// 代理（TLS-to-proxy）暂不支持，必须拒绝而非明文发送凭据
        assert!(parse_proxy_url("https://user:pass@proxy.example.com:443").is_none());

        // Windows 分协议格式优先选用 https，其次 socks
        let win = parse_windows_proxy_server("http=127.0.0.1:8080;https=127.0.0.1:7890").unwrap();
        assert_eq!(win.kind, ProxyKind::HttpConnect);
        assert_eq!(win.port, 7890);

        let win_socks = parse_windows_proxy_server("socks=127.0.0.1:1080").unwrap();
        assert_eq!(win_socks.kind, ProxyKind::Socks5);
        assert_eq!(win_socks.port, 1080);

        // HTTP 优先模式在 http=...;socks=... 下优先返回 HTTP 代理，纯 socks 时仍回落 SOCKS5
        let win_http_pref =
            parse_windows_http_proxy_server("http=127.0.0.1:8080;socks=127.0.0.1:1080").unwrap();
        assert_eq!(win_http_pref.kind, ProxyKind::HttpConnect);
        assert_eq!(win_http_pref.port, 8080);

        let win_http_fallback_socks =
            parse_windows_http_proxy_server("socks=127.0.0.1:1080").unwrap();
        assert_eq!(win_http_fallback_socks.kind, ProxyKind::Socks5);
        assert_eq!(win_http_fallback_socks.port, 1080);
    }

    #[test]
    fn distinguishes_tls_transport_drop_from_certificate_errors() {
        assert!(is_tls_transport_drop_message("unexpected EOF"));
        assert!(is_tls_transport_drop_message(
            "An existing connection was forcibly closed by the remote host (os error 10054)"
        ));
        assert!(!is_tls_transport_drop_message(
            "certificate CN does not match hostname (-2146762481)"
        ));
        assert!(!is_tls_transport_drop_message(
            "The certificate chain was issued by an authority that is not trusted"
        ));
    }

    #[test]
    fn bypasses_local_private_and_override_rules() {
        assert!(is_local_or_private_host("localhost"));
        assert!(is_local_or_private_host("127.0.0.1"));
        assert!(is_local_or_private_host("192.168.1.25"));
        assert!(is_local_or_private_host("10.0.0.8"));
        assert!(is_local_or_private_host("fe80::1"));
        assert!(is_local_or_private_host("mail.corp.local"));
        assert!(!is_local_or_private_host("imap.gmail.com"));
        assert!(!is_local_or_private_host("imap.qq.com"));

        let rules = "localhost;127.*;*.corp.example;10.*;[::1]:8080;2001:db8::1;<local>";
        assert!(matches_bypass_list("intranet", rules));
        assert!(matches_bypass_list("mail.corp.example", rules));
        assert!(matches_bypass_list("::1", rules));
        assert!(matches_bypass_list("2001:db8::1", rules));
        assert!(!matches_bypass_list("imap.gmail.com", rules));
    }

    #[test]
    fn no_proxy_blocks_windows_system_proxy_fallback() {
        let sys_proxy = || parse_proxy_url("http://127.0.0.1:7890");
        let env_proxy = vec!["http://127.0.0.1:8080".to_string()];

        // 命中 NO_PROXY 时必须直接返回 None，不得再回落系统代理
        assert!(resolve_proxy_endpoint(
            "imap.corp.example",
            "*.corp.example",
            &env_proxy,
            sys_proxy
        )
        .is_none());
        // 未命中时优先环境变量，其次系统代理
        assert_eq!(
            resolve_proxy_endpoint("imap.gmail.com", "*.corp.example", &env_proxy, sys_proxy)
                .unwrap()
                .port,
            8080
        );
        assert_eq!(
            resolve_proxy_endpoint("imap.gmail.com", "*.corp.example", &[], sys_proxy)
                .unwrap()
                .port,
            7890
        );
    }

    #[test]
    fn rejects_crlf_injection_and_brackets_ipv6_authority() {
        assert!(format_connect_authority("imap.gmail.com\r\nX-Injected: 1", 993).is_err());
        assert!(format_connect_authority("bad host", 993).is_err());
        assert_eq!(
            format_connect_authority("2001:db8::1", 993).unwrap(),
            "[2001:db8::1]:993"
        );
        assert_eq!(
            format_connect_authority("[2001:db8::1]", 993).unwrap(),
            "[2001:db8::1]:993"
        );
    }

    #[test]
    fn http_connect_tunnel_preserves_following_server_bytes() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut buf = [0u8; 512];
            let n = sock.read(&mut buf).unwrap();
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            assert!(req.starts_with("CONNECT imap.gmail.com:993 HTTP/1.1\r\n"));
            assert!(req.contains("Proxy-Authorization: Basic "));
            sock.write_all(b"HTTP/1.1 200 Connection Established\r\n\r\n* OK Gimap ready\r\n")
                .unwrap();
        });

        let proxy = ProxyEndpoint {
            kind: ProxyKind::HttpConnect,
            host: "127.0.0.1".to_string(),
            port,
            username: Some("u".to_string()),
            password: Some("p".to_string()),
        };
        let mut stream = connect_via_proxy(
            &proxy,
            "imap.gmail.com",
            993,
            Duration::from_secs(5),
            Duration::from_secs(5),
        )
        .unwrap();
        let mut greeting = String::new();
        stream.read_to_string(&mut greeting).unwrap();
        assert_eq!(greeting, "* OK Gimap ready\r\n");
        handle.join().unwrap();
    }

    #[test]
    fn socks5_tunnel_uses_remote_domain_and_preserves_following_bytes() {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let port = listener.local_addr().unwrap().port();
        let handle = thread::spawn(move || {
            let (mut sock, _) = listener.accept().unwrap();
            let mut greet = [0u8; 3];
            sock.read_exact(&mut greet).unwrap();
            assert_eq!(greet, [0x05, 0x01, 0x00]);
            sock.write_all(&[0x05, 0x00]).unwrap();

            let mut head = [0u8; 5];
            sock.read_exact(&mut head).unwrap();
            assert_eq!(&head[..4], &[0x05, 0x01, 0x00, 0x03]);
            let domain_len = head[4] as usize;
            let mut body = vec![0u8; domain_len + 2];
            sock.read_exact(&mut body).unwrap();
            assert_eq!(&body[..domain_len], b"smtp.gmail.com");
            assert_eq!(
                u16::from_be_bytes([body[domain_len], body[domain_len + 1]]),
                465
            );

            // 返回 SOCKS5 成功 + 紧跟的 SMTP 问候
            let mut reply = vec![0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0x01, 0xd1];
            reply.extend_from_slice(b"220 smtp.gmail.com ESMTP\r\n");
            sock.write_all(&reply).unwrap();
        });

        let proxy = ProxyEndpoint {
            kind: ProxyKind::Socks5,
            host: "127.0.0.1".to_string(),
            port,
            username: None,
            password: None,
        };
        let mut stream = connect_via_proxy(
            &proxy,
            "smtp.gmail.com",
            465,
            Duration::from_secs(5),
            Duration::from_secs(5),
        )
        .unwrap();
        let mut greeting = String::new();
        stream.read_to_string(&mut greeting).unwrap();
        assert_eq!(greeting, "220 smtp.gmail.com ESMTP\r\n");
        handle.join().unwrap();
    }
}
