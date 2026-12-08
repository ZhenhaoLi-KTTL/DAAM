//! Send the frozen shutdown request within the shell's shared exit deadline.

use std::io::{self, ErrorKind, Read, Write};
use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4, TcpStream};
use std::time::{Duration, Instant};

fn remaining(deadline: Instant) -> io::Result<Duration> {
    let timeout = deadline.saturating_duration_since(Instant::now());
    if timeout.is_zero() {
        return Err(io::Error::new(
            ErrorKind::TimedOut,
            "backend shutdown expired",
        ));
    }
    Ok(timeout)
}

pub(crate) fn request_shutdown(port: u16, token: &str, deadline: Instant) -> io::Result<()> {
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
    let body = r#"{"reason":"app_exit"}"#;
    let request = format!(
        "POST /internal/shutdown HTTP/1.1\r\n\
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

    let mut response = [0; 128];
    let mut length = 0;
    while length < response.len() {
        stream.set_read_timeout(Some(remaining(deadline)?))?;
        let received = stream.read(&mut response[length..])?;
        if received == 0 {
            break;
        }
        length += received;
        if let Some(end) = response[..length].iter().position(|byte| *byte == b'\n') {
            let line = &response[..end];
            let mut fields = line
                .strip_suffix(b"\r")
                .unwrap_or(line)
                .split(|byte| *byte == b' ');
            let version = fields.next();
            let status = fields.next();
            if matches!(version, Some(b"HTTP/1.1" | b"HTTP/1.0"))
                && matches!(status, Some(b"200" | b"202"))
            {
                return Ok(());
            }
            break;
        }
    }
    Err(io::Error::new(
        ErrorKind::InvalidData,
        "backend did not acknowledge shutdown",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;
    use std::thread;

    fn exchange(status: &'static str) -> io::Result<()> {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0))?;
        let address = listener.local_addr()?;
        let token = "ab".repeat(32);
        let expected_token = token.clone();
        let server = thread::spawn(move || -> io::Result<()> {
            let (mut peer, _) = listener.accept()?;
            peer.set_read_timeout(Some(Duration::from_secs(2)))?;
            let body = br#"{"reason":"app_exit"}"#;
            let mut reader = BufReader::new(&mut peer);
            let mut headers = String::new();
            while !headers.ends_with("\r\n\r\n") && reader.read_line(&mut headers)? != 0 {}
            assert!(headers.starts_with("POST /internal/shutdown HTTP/1.1\r\n"));
            assert!(headers.contains(&format!("Host: {address}\r\n")));
            assert!(headers.contains(&format!("X-DAAM-Token: {expected_token}\r\n")));
            assert!(headers.contains(&format!("Content-Length: {}\r\n", body.len())));
            assert!(headers.contains("Content-Type: application/json\r\n"));
            let mut received = [0; 21];
            reader.read_exact(&mut received)?;
            assert_eq!(&received, body);
            write!(peer, "HTTP/1.1 {status}\r\nContent-Length: 0\r\n\r\n")
        });
        let result = request_shutdown(
            address.port(),
            &token,
            Instant::now() + Duration::from_secs(2),
        );
        server.join().expect("test server panicked")?;
        result
    }

    #[test]
    fn accepts_frozen_http_statuses() -> io::Result<()> {
        exchange("200 OK")?;
        exchange("202 Accepted")?;
        exchange("200")?;
        exchange("202")
    }

    #[test]
    fn rejects_failed_shutdown_and_invalid_configuration() {
        assert_eq!(
            exchange("401 Unauthorized").unwrap_err().kind(),
            ErrorKind::InvalidData
        );
        assert_eq!(
            request_shutdown(18765, "invalid", Instant::now())
                .unwrap_err()
                .kind(),
            ErrorKind::InvalidInput,
        );
        assert_eq!(
            request_shutdown(18765, &"ab".repeat(32), Instant::now())
                .unwrap_err()
                .kind(),
            ErrorKind::TimedOut,
        );
    }
}
