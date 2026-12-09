//! Authenticated loopback HTTP for tray recovery operations.

use std::io::{self, ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream};
use std::time::{Duration, Instant};

use serde::Deserialize;

const MAX_RESPONSE: usize = 16 * 1024;

#[derive(Clone, Copy)]
pub(crate) enum ShutdownReason {
    AppExit,
    Restart,
}

impl ShutdownReason {
    fn body(self) -> &'static str {
        match self {
            Self::AppExit => r#"{"reason":"app_exit"}"#,
            Self::Restart => r#"{"reason":"restart"}"#,
        }
    }
}

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let timeout = deadline.saturating_duration_since(Instant::now());
    if timeout.is_zero() {
        return Err(io::Error::new(
            ErrorKind::TimedOut,
            "backend request timed out",
        ));
    }
    Ok(timeout)
}

fn request(
    port: u16,
    token: &str,
    method: &str,
    path: &str,
    body: &str,
    expected_statuses: &[&str],
    read_body: bool,
    deadline: Instant,
) -> io::Result<Vec<u8>> {
    if port == 0
        || token.len() != 64
        || !token
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
    {
        return Err(io::Error::new(
            ErrorKind::InvalidInput,
            "invalid backend port or token",
        ));
    }
    let address = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
    let mut stream = TcpStream::connect_timeout(&address, remaining(deadline)?)?;
    let request = format!(
        "{method} {path} HTTP/1.1\r\n\
         Host: {address}\r\n\
         X-DAAM-Token: {token}\r\n\
         Content-Type: application/json\r\n\
         Content-Length: {}\r\n\
         Connection: close\r\n\r\n\
         {body}",
        body.len(),
    );
    let mut bytes = request.as_bytes();
    while !bytes.is_empty() {
        stream.set_write_timeout(Some(remaining(deadline)?))?;
        let sent = stream.write(bytes)?;
        if sent == 0 {
            return Err(ErrorKind::WriteZero.into());
        }
        bytes = &bytes[sent..];
    }

    let invalid = || io::Error::new(ErrorKind::InvalidData, "invalid DAAM backend response");
    let mut response = Vec::new();
    let mut buffer = [0; 2048];
    let mut parsed_status = false;
    let mut content = None;
    while response.len() < MAX_RESPONSE {
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let received = stream.read(&mut buffer)?;
        if received == 0 {
            break;
        }
        response.extend_from_slice(&buffer[..received]);
        if !parsed_status {
            if let Some(end) = response.iter().position(|byte| *byte == b'\n') {
                let line = std::str::from_utf8(&response[..end]).map_err(|_| invalid())?;
                let mut fields = line.split_ascii_whitespace();
                if !matches!(fields.next(), Some("HTTP/1.1" | "HTTP/1.0"))
                    || !fields
                        .next()
                        .is_some_and(|status| expected_statuses.contains(&status))
                {
                    return Err(invalid());
                }
                if !read_body {
                    return Ok(Vec::new());
                }
                parsed_status = true;
            }
        }
        if parsed_status && content.is_none() {
            if let Some(index) = response.windows(4).position(|window| window == b"\r\n\r\n") {
                let headers = std::str::from_utf8(&response[..index]).map_err(|_| invalid())?;
                let start = index + 4;
                let length = headers
                    .lines()
                    .filter_map(|line| line.split_once(':'))
                    .find(|(name, _)| name.eq_ignore_ascii_case("Content-Length"))
                    .and_then(|(_, value)| value.trim().parse::<usize>().ok())
                    .filter(|length| *length <= MAX_RESPONSE.saturating_sub(start))
                    .ok_or_else(invalid)?;
                content = Some((start, start + length));
            }
        }
        if let Some((start, end)) = content {
            if response.len() >= end {
                return Ok(response[start..end].to_vec());
            }
        }
    }
    Err(invalid())
}

pub(crate) fn request_shutdown(
    port: u16,
    token: &str,
    reason: ShutdownReason,
    deadline: Instant,
) -> io::Result<()> {
    request(
        port,
        token,
        "POST",
        "/internal/shutdown",
        reason.body(),
        &["200", "202"],
        false,
        deadline,
    )?;
    Ok(())
}

pub(crate) fn export_diagnostics(port: u16, token: &str) -> io::Result<String> {
    #[derive(Deserialize)]
    struct Export {
        path: String,
    }

    let response = request(
        port,
        token,
        "POST",
        "/api/v1/ops/diagnostics/export",
        "",
        &["200"],
        true,
        Instant::now() + Duration::from_secs(5),
    )?;
    let export: Export = serde_json::from_slice(&response)
        .map_err(|_| io::Error::new(ErrorKind::InvalidData, "invalid diagnostics response"))?;
    if export.path.is_empty() || export.path.chars().any(char::is_control) {
        return Err(io::Error::new(
            ErrorKind::InvalidData,
            "invalid diagnostics path",
        ));
    }
    Ok(export.path)
}

#[cfg(all(test, feature = "custom-protocol"))]
pub(crate) fn system_status(port: u16, token: &str) -> io::Result<serde_json::Value> {
    let response = request(
        port,
        token,
        "GET",
        "/api/v1/system/status",
        "",
        &["200"],
        true,
        Instant::now() + Duration::from_secs(2),
    )?;
    serde_json::from_slice(&response).map_err(io::Error::other)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::thread;

    fn exchange<T>(
        path: &'static str,
        body: &'static str,
        status: &'static str,
        response: &'static str,
        client: impl FnOnce(u16, &str) -> io::Result<T>,
    ) -> io::Result<T> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = listener.local_addr()?;
        let token = "ab".repeat(32);
        let expected_token = token.clone();
        let server = thread::spawn(move || -> io::Result<()> {
            let (mut peer, _) = listener.accept()?;
            peer.set_read_timeout(Some(Duration::from_secs(2)))?;
            let mut reader = BufReader::new(&mut peer);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") && reader.read_line(&mut headers)? != 0 {}
            assert!(headers.starts_with(&format!("POST {path} HTTP/1.1\r\n")));
            assert!(headers.contains(&format!("Host: {address}\r\n")));
            assert!(headers.contains(&format!("X-DAAM-Token: {expected_token}\r\n")));
            assert!(headers.contains(&format!("Content-Length: {}\r\n", body.len())));
            assert!(headers.contains("Content-Type: application/json\r\n"));
            let mut received = vec![0; body.len()];
            reader.read_exact(&mut received)?;
            assert_eq!(&received, body.as_bytes());
            let headers = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\n\r\n",
                response.len()
            );
            peer.write_all(headers.as_bytes())?;
            if !response.is_empty() {
                peer.write_all(response.as_bytes())?;
            }
            Ok(())
        });
        let result = client(address.port(), &token);
        server.join().expect("test server panicked")?;
        result
    }

    #[test]
    fn accepts_frozen_http_statuses_and_restart_reason() -> io::Result<()> {
        for (status, reason) in [
            ("200 OK", ShutdownReason::AppExit),
            ("202 Accepted", ShutdownReason::Restart),
            ("200", ShutdownReason::AppExit),
            ("202", ShutdownReason::Restart),
        ] {
            exchange(
                "/internal/shutdown",
                reason.body(),
                status,
                "",
                |port, token| {
                    request_shutdown(port, token, reason, Instant::now() + Duration::from_secs(2))
                },
            )?;
        }
        Ok(())
    }

    #[test]
    fn rejects_failed_shutdown_and_invalid_configuration() {
        let reason = ShutdownReason::Restart;
        let result = exchange(
            "/internal/shutdown",
            reason.body(),
            "401 Unauthorized",
            "",
            |p, t| request_shutdown(p, t, reason, Instant::now() + Duration::from_secs(2)),
        );
        assert_eq!(result.unwrap_err().kind(), ErrorKind::InvalidData);
        assert_eq!(
            request_shutdown(18765, "invalid", reason, Instant::now())
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidInput,
        );
        assert_eq!(
            request_shutdown(18765, &"ab".repeat(32), reason, Instant::now())
                .unwrap_err()
                .kind(),
            ErrorKind::TimedOut,
        );
    }

    #[test]
    fn extracts_diagnostics_path_and_rejects_failed_response() -> io::Result<()> {
        let endpoint = "/api/v1/ops/diagnostics/export";
        let path = exchange(
            endpoint,
            "",
            "200 OK",
            r#"{"path":"L:\\DAAM\\diagnostics\\报告.zip"}"#,
            export_diagnostics,
        )?;
        assert_eq!(path, r"L:\DAAM\diagnostics\报告.zip");
        for (status, response) in [("500", "{}"), ("200", "{}"), ("200", r#"{"path":""}"#)] {
            assert_eq!(
                exchange(endpoint, "", status, response, export_diagnostics)
                    .unwrap_err()
                    .kind(),
                ErrorKind::InvalidData,
            );
        }
        Ok(())
    }
}
