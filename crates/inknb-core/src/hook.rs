use sha2::{Digest, Sha256};
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BackoffPolicy {
    pub initial_ms: u64,
    pub max_ms: u64,
}

impl Default for BackoffPolicy {
    fn default() -> Self {
        Self {
            initial_ms: 1_000,
            max_ms: 60_000,
        }
    }
}

impl BackoffPolicy {
    pub fn new(initial_ms: u64, max_ms: u64) -> Result<Self, String> {
        if initial_ms < 50 {
            return Err("Use an initial backoff of at least 50 milliseconds.".into());
        }
        if max_ms < initial_ms {
            return Err("Max backoff must be at least the initial backoff.".into());
        }
        Ok(Self { initial_ms, max_ms })
    }

    pub fn delay_for_attempt(&self, attempt: u32) -> Duration {
        if attempt == 0 {
            return Duration::ZERO;
        }
        let shift = (attempt - 1).min(20);
        let delay = self
            .initial_ms
            .saturating_mul(1u64 << shift)
            .min(self.max_ms);
        Duration::from_millis(delay)
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SignatureEncoding {
    Hex,
    Base64,
}

#[derive(Clone, Debug)]
pub struct WebhookSignature {
    pub secret: String,
    pub header: String,
    pub prefix: String,
    pub encoding: SignatureEncoding,
}

#[derive(Clone, Debug)]
pub struct WebhookConfig {
    pub url: String,
    pub user_agent: String,
    pub timeout_secs: u64,
    pub headers: Vec<String>,
    pub signature: Option<WebhookSignature>,
}

pub fn default_user_agent() -> String {
    format!("inknb-hook/{}", env!("CARGO_PKG_VERSION"))
}

pub fn validate_webhook_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.chars().any(|character| character.is_whitespace() || character.is_control())
    {
        return Err("Use a valid http:// or https:// webhook URL.".into());
    }
    let remainder = trimmed
        .strip_prefix("https://")
        .or_else(|| trimmed.strip_prefix("http://"))
        .ok_or_else(|| "Webhook URL must start with http:// or https://.".to_string())?;
    let host = remainder.split(['/', '?', '#']).next().unwrap_or_default();
    if host.is_empty() || host.starts_with('@') || host.contains('@') {
        return Err("Webhook URL must include a host without embedded credentials.".into());
    }
    Ok(trimmed.to_owned())
}

pub fn redact_webhook_target(url: &str) -> String {
    if let Some((scheme, remainder)) = url.split_once("://") {
        let authority = remainder.split(['/', '?', '#']).next().unwrap_or_default();
        if !authority.is_empty() {
            return format!("webhook:{scheme}://{authority}");
        }
    }
    "webhook".into()
}

pub fn is_executable_file(path: &Path) -> bool {
    path.is_file()
        && std::fs::metadata(path)
            .map(|metadata| metadata.permissions().mode() & 0o111 != 0)
            .unwrap_or(false)
}

pub fn resolve_executable(command: &str) -> Result<PathBuf, String> {
    if command.trim().is_empty() {
        return Err("Supply a hook executable.".into());
    }
    if command.contains('/') {
        let candidate = PathBuf::from(command);
        let resolved = if candidate.is_absolute() {
            candidate
        } else {
            std::env::current_dir()
                .map_err(|error| error.to_string())?
                .join(candidate)
        };
        if !is_executable_file(&resolved) {
            return Err(format!("Hook executable is not runnable: {}", resolved.display()));
        }
        return Ok(resolved.canonicalize().unwrap_or(resolved));
    }
    let mut directories: Vec<PathBuf> =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect();
    for fallback in ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"] {
        let path = PathBuf::from(fallback);
        if !directories.contains(&path) {
            directories.push(path);
        }
    }
    if let Some(home) = dirs::home_dir() {
        let local_bin = home.join(".local/bin");
        if !directories.contains(&local_bin) {
            directories.push(local_bin);
        }
    }
    for directory in directories {
        let candidate = directory.join(command);
        if is_executable_file(&candidate) {
            return Ok(candidate.canonicalize().unwrap_or(candidate));
        }
    }
    Err(format!("Hook executable not found in PATH: {command}"))
}

pub fn hmac_sha256(secret: &[u8], payload: &[u8]) -> [u8; 32] {
    let mut key_block = [0u8; 64];
    if secret.len() > 64 {
        let digest = Sha256::digest(secret);
        key_block[..32].copy_from_slice(&digest);
    } else {
        key_block[..secret.len()].copy_from_slice(secret);
    }
    let mut inner_pad = [0x36u8; 64];
    let mut outer_pad = [0x5cu8; 64];
    for index in 0..64 {
        inner_pad[index] ^= key_block[index];
        outer_pad[index] ^= key_block[index];
    }
    let mut inner_hasher = Sha256::new();
    inner_hasher.update(inner_pad);
    inner_hasher.update(payload);
    let inner_digest = inner_hasher.finalize();

    let mut outer_hasher = Sha256::new();
    outer_hasher.update(outer_pad);
    outer_hasher.update(inner_digest);
    let digest = outer_hasher.finalize();
    let mut result = [0u8; 32];
    result.copy_from_slice(&digest);
    result
}

pub fn sign_hmac_sha256(secret: &[u8], payload: &[u8], encoding: SignatureEncoding) -> String {
    let digest = hmac_sha256(secret, payload);
    match encoding {
        SignatureEncoding::Hex => digest.iter().map(|byte| format!("{byte:02x}")).collect(),
        SignatureEncoding::Base64 => encode_base64(&digest),
    }
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut output = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let first = chunk[0] as u32;
        let second = chunk.get(1).copied().unwrap_or(0) as u32;
        let third = chunk.get(2).copied().unwrap_or(0) as u32;
        let combined = (first << 16) | (second << 8) | third;
        output.push(TABLE[((combined >> 18) & 0x3f) as usize] as char);
        output.push(TABLE[((combined >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            output.push(TABLE[((combined >> 6) & 0x3f) as usize] as char);
        } else {
            output.push('=');
        }
        if chunk.len() > 2 {
            output.push(TABLE[(combined & 0x3f) as usize] as char);
        } else {
            output.push('=');
        }
    }
    output
}

pub fn summarize_error(text: &str, max_chars: usize) -> String {
    let line = text
        .lines()
        .rev()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or_default();
    let compact: String = line.split_whitespace().collect::<Vec<_>>().join(" ");
    if compact.chars().count() <= max_chars {
        return compact;
    }
    let truncated: String = compact.chars().take(max_chars.saturating_sub(1)).collect();
    format!("{truncated}…")
}

pub fn deliver_command(executable: &Path, args: &[String], body: &[u8]) -> Result<(), String> {
    let mut child = Command::new(executable)
        .args(args)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|error| format!("Could not start hook executable: {error}"))?;
    let written = {
        let mut stdin = child
            .stdin
            .take()
            .ok_or("The hook has no input stream.")?;
        stdin
            .write_all(body)
            .and_then(|()| stdin.write_all(b"\n"))
    };
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not wait for hook executable: {error}"))?;
    if written.is_ok() && output.status.success() {
        return Ok(());
    }
    let stderr_summary = summarize_error(&String::from_utf8_lossy(&output.stderr), 300);
    let stdout_summary = summarize_error(&String::from_utf8_lossy(&output.stdout), 300);
    let detail = if !stderr_summary.is_empty() {
        stderr_summary
    } else if !stdout_summary.is_empty() {
        stdout_summary
    } else if let Err(error) = written {
        error.to_string()
    } else {
        String::new()
    };
    let status = output
        .status
        .code()
        .map(|code| format!("exit status {code}"))
        .unwrap_or_else(|| "terminated by signal".into());
    if detail.is_empty() {
        Err(format!("Hook failed ({status})."))
    } else {
        Err(format!("Hook failed ({status}): {detail}"))
    }
}

pub fn deliver_webhook(
    config: &WebhookConfig,
    event_id: &str,
    event_kind: &str,
    consumer: &str,
    body: &[u8],
) -> Result<(), String> {
    let curl = if is_executable_file(Path::new("/usr/bin/curl")) {
        PathBuf::from("/usr/bin/curl")
    } else {
        resolve_executable("curl")?
    };
    let mut command = Command::new(curl);
    command
        .args([
            "--disable",
            "--silent",
            "--show-error",
            "--max-time",
            &config.timeout_secs.to_string(),
            "--proto",
            "=http,https",
            "--proto-redir",
            "=http,https",
            "-X",
            "POST",
            "--user-agent",
            &config.user_agent,
            "-H",
            "Content-Type: application/json",
            "-H",
            &format!("X-Inknb-Event-Id: {event_id}"),
            "-H",
            &format!("X-Inknb-Event-Kind: {event_kind}"),
            "-H",
            &format!("X-Inknb-Consumer: {consumer}"),
        ]);
    if let Some(signature) = &config.signature {
        let digest = sign_hmac_sha256(signature.secret.as_bytes(), body, signature.encoding);
        command.args([
            "-H",
            &format!("{}: {}{}", signature.header, signature.prefix, digest),
        ]);
    }
    for header in &config.headers {
        command.args(["-H", header]);
    }
    command
        .args(["--data-binary", "@-", "-w", "\n%{http_code}", "--url", &config.url])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = command
        .spawn()
        .map_err(|error| format!("Could not start webhook request: {error}"))?;
    let written = {
        let mut stdin = child
            .stdin
            .take()
            .ok_or("The webhook client has no input stream.")?;
        stdin.write_all(body)
    };
    let output = child
        .wait_with_output()
        .map_err(|error| format!("Could not read webhook response: {error}"))?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let (response_body, status_line) = stdout
        .rsplit_once('\n')
        .unwrap_or(("", stdout.as_ref()));
    let status_code = status_line.trim().parse::<u16>().unwrap_or(0);
    if written.is_ok() && output.status.success() && (200..=299).contains(&status_code) {
        return Ok(());
    }
    if status_code > 0 {
        let detail = summarize_error(response_body, 240);
        if detail.is_empty() {
            return Err(format!("Webhook returned HTTP {status_code}."));
        }
        return Err(format!("Webhook returned HTTP {status_code}: {detail}"));
    }
    let stderr = summarize_error(&String::from_utf8_lossy(&output.stderr), 240);
    if !stderr.is_empty() {
        Err(format!("Webhook request failed: {stderr}"))
    } else if let Err(error) = written {
        Err(format!("Webhook request failed: {error}"))
    } else {
        Err("Webhook request failed.".into())
    }
}

pub fn iso8601_now() -> String {
    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    format_unix_timestamp(seconds)
}

fn format_unix_timestamp(timestamp: u64) -> String {
    let days = (timestamp / 86_400) as i64;
    let time_of_day = timestamp % 86_400;
    let hour = time_of_day / 3_600;
    let minute = (time_of_day % 3_600) / 60;
    let second = time_of_day % 60;

    let shifted = days + 719_468;
    let era = if shifted >= 0 { shifted } else { shifted - 146_096 } / 146_097;
    let day_of_era = (shifted - era * 146_097) as u64;
    let year_of_era =
        (day_of_era - day_of_era / 1_460 + day_of_era / 36_524 - day_of_era / 146_096) / 365;
    let mut year = year_of_era as i64 + era * 400;
    let day_of_year = day_of_era - (365 * year_of_era + year_of_era / 4 - year_of_era / 100);
    let month_prime = (5 * day_of_year + 2) / 153;
    let day = day_of_year - (153 * month_prime + 2) / 5 + 1;
    let month = if month_prime < 10 {
        month_prime + 3
    } else {
        month_prime - 9
    };
    if month <= 2 {
        year += 1;
    }
    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}Z")
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;
    use std::net::TcpListener;

    #[test]
    fn exponential_backoff_grows_and_caps() {
        let policy = BackoffPolicy::new(1_000, 10_000).unwrap();
        assert_eq!(policy.delay_for_attempt(0), Duration::ZERO);
        assert_eq!(policy.delay_for_attempt(1), Duration::from_secs(1));
        assert_eq!(policy.delay_for_attempt(2), Duration::from_secs(2));
        assert_eq!(policy.delay_for_attempt(3), Duration::from_secs(4));
        assert_eq!(policy.delay_for_attempt(4), Duration::from_secs(8));
        assert_eq!(policy.delay_for_attempt(5), Duration::from_secs(10));
        assert_eq!(policy.delay_for_attempt(25), Duration::from_secs(10));
        assert!(BackoffPolicy::new(10, 1_000).is_err());
        assert!(BackoffPolicy::new(2_000, 1_000).is_err());
    }

    #[test]
    fn hmac_sha256_matches_rfc4231_vector() {
        let key = b"Jefe";
        let data = b"what do ya want for nothing?";
        let expected_hex = "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843";
        assert_eq!(
            sign_hmac_sha256(key, data, SignatureEncoding::Hex),
            expected_hex
        );
        assert_eq!(
            sign_hmac_sha256(key, data, SignatureEncoding::Base64),
            "W9zBRr9gdU5qBCQmCJV1x1oAPwidJzmDnexYuWTsOEM="
        );
    }

    #[test]
    fn resolves_path_executables_and_rejects_missing_commands() {
        let resolved = resolve_executable("sh").unwrap();
        assert!(resolved.is_absolute());
        assert!(is_executable_file(&resolved));
        assert!(resolve_executable("inknb-definitely-missing-command-xyz").is_err());
    }

    #[test]
    fn validates_and_redacts_webhook_urls() {
        assert!(validate_webhook_url("https://relay.t3.codes/webhooks/secret-token").is_ok());
        assert!(validate_webhook_url("http://127.0.0.1:8080/hook").is_ok());
        assert!(validate_webhook_url("ftp://example.com/hook").is_err());
        assert!(validate_webhook_url("https://user:pass@example.com/hook").is_err());
        assert_eq!(
            redact_webhook_target("https://relay.t3.codes/webhooks/whk_secret123?token=abc"),
            "webhook:https://relay.t3.codes"
        );
    }

    #[test]
    fn webhook_delivery_sends_user_agent_signature_and_surfaces_http_errors() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let mut captured = Vec::new();
            for status in ["202 Accepted", "403 Forbidden"] {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(2)))
                    .unwrap();
                let mut buffer = Vec::new();
                let mut chunk = [0u8; 4096];
                loop {
                    match stream.read(&mut chunk) {
                        Ok(0) => break,
                        Ok(read) => {
                            buffer.extend_from_slice(&chunk[..read]);
                            let text = String::from_utf8_lossy(&buffer);
                            if let Some((head, body)) = text.split_once("\r\n\r\n") {
                                let content_length = head
                                    .lines()
                                    .find_map(|line| {
                                        let (name, value) = line.split_once(':')?;
                                        if name.eq_ignore_ascii_case("content-length") {
                                            value.trim().parse::<usize>().ok()
                                        } else {
                                            None
                                        }
                                    })
                                    .unwrap_or(0);
                                if body.len() >= content_length {
                                    break;
                                }
                            }
                        }
                        Err(_) => break,
                    }
                }
                captured.push(String::from_utf8_lossy(&buffer).into_owned());
                let body = if status.starts_with("403") {
                    "Forbidden by WAF"
                } else {
                    "ok"
                };
                let response = format!(
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(response.as_bytes());
            }
            captured
        });

        let payload = br#"{"cursor":1,"kind":"request.created"}"#;
        let config = WebhookConfig {
            url: format!("http://{address}/webhook"),
            user_agent: default_user_agent(),
            timeout_secs: 5,
            headers: vec!["X-Custom-Header: test-value".into()],
            signature: Some(WebhookSignature {
                secret: "top-secret".into(),
                header: "X-Inknb-Signature-256".into(),
                prefix: "sha256=".into(),
                encoding: SignatureEncoding::Hex,
            }),
        };

        deliver_webhook(
            &config,
            "00000000-0000-4000-8000-000000000001",
            "request.created",
            "t3-relay",
            payload,
        )
        .unwrap();

        let error = deliver_webhook(
            &config,
            "00000000-0000-4000-8000-000000000002",
            "request.created",
            "t3-relay",
            payload,
        )
        .unwrap_err();
        assert!(error.contains("HTTP 403"));
        assert!(error.contains("Forbidden by WAF"));

        let captured = server.join().unwrap();
        let first = captured[0].to_ascii_lowercase();
        let expected_sig = format!(
            "x-inknb-signature-256: sha256={}",
            sign_hmac_sha256(b"top-secret", payload, SignatureEncoding::Hex)
        );
        assert!(first.contains(&format!("user-agent: {}", default_user_agent().to_ascii_lowercase())));
        assert!(first.contains("x-inknb-event-kind: request.created"));
        assert!(first.contains("x-inknb-consumer: t3-relay"));
        assert!(first.contains("x-custom-header: test-value"));
        assert!(first.contains(&expected_sig));
    }

    #[test]
    fn command_delivery_summarizes_stderr_on_failure() {
        let sh = resolve_executable("sh").unwrap();
        let ok = deliver_command(&sh, &["-c".into(), "cat > /dev/null".into()], b"{}");
        assert!(ok.is_ok());

        let error = deliver_command(
            &sh,
            &[
                "-c".into(),
                "echo 'Traceback (most recent call last):' >&2; echo 'urllib.error.HTTPError: HTTP Error 403: Forbidden' >&2; exit 1".into(),
            ],
            b"{}",
        )
        .unwrap_err();
        assert!(error.contains("exit status 1"));
        assert!(error.contains("HTTP Error 403: Forbidden"));
        assert!(!error.contains("Traceback"));
    }
}
