//! Loopback-only UI, with explicit host matching and same-origin API headers.
//! Internet invites never expose the LAN packet API.
use crate::peer::{App, Kind};
use std::{
    io::{self, BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

const CSP: &str = "default-src 'self'; script-src 'self' blob:; worker-src blob:; connect-src 'self' https://ppng.io; base-uri 'none'; frame-ancestors 'none'; form-action 'none'; object-src 'none'; img-src blob: data:; media-src blob:";
const MAX_HTTP: usize = 12;
const STATIC: &[(&str, &str, &[u8])] = &[
    (
        "/",
        "text/html; charset=utf-8",
        include_bytes!("index.html"),
    ),
    (
        "/low.css",
        "text/css; charset=utf-8",
        include_bytes!("low.css"),
    ),
    (
        "/transport.js",
        "text/javascript; charset=utf-8",
        include_bytes!("transport.js"),
    ),
    (
        "/storage.js",
        "text/javascript; charset=utf-8",
        include_bytes!("storage.js"),
    ),
    (
        "/requests.js",
        "text/javascript; charset=utf-8",
        include_bytes!("requests.js"),
    ),
    (
        "/home.js",
        "text/javascript; charset=utf-8",
        include_bytes!("home.js"),
    ),
    (
        "/relay-media.js",
        "text/javascript; charset=utf-8",
        include_bytes!("relay-media.js"),
    ),
    (
        "/calls.js",
        "text/javascript; charset=utf-8",
        include_bytes!("calls.js"),
    ),
    (
        "/app.js",
        "text/javascript; charset=utf-8",
        include_bytes!("app.js"),
    ),
];

/// Build from the same embedded resources as the web UI. No session state
/// is consulted, so the exported file has no user data or credentials.
pub fn portable() -> String {
    let csp = "default-src 'none'; connect-src https://ppng.io; script-src 'unsafe-inline' blob:; worker-src blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; img-src blob: data:; media-src blob:";
    let mut html = include_str!("index.html").replace(
        r#"<link rel="stylesheet" href="/low.css">"#,
        &format!(
            r#"<meta http-equiv="Content-Security-Policy" content="{csp}">
  <style>{}</style>"#,
            include_str!("low.css")
        ),
    );
    let mut scripts = String::new();
    for &(path, _, bytes) in STATIC {
        if path.ends_with(".js") {
            html = html.replace(&format!("  <script defer src=\"{path}\"></script>\n"), "");
            scripts.push_str("<script>\n");
            scripts.push_str(std::str::from_utf8(bytes).unwrap());
            scripts.push_str("\n</script>\n");
        }
    }
    html.replace("</body>", &(scripts + "</body>"))
}

fn reply(
    mut out: impl Write,
    status: &str,
    mime: &str,
    generation: u64,
    event: Option<(u64, Kind)>,
    data: &[u8],
) -> io::Result<()> {
    write!(
        out,
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: {mime}\r\n"
    )?;
    if !status.starts_with("204") {
        write!(out, "Content-Length: {}\r\n", data.len())?;
    }
    write!(out, "X-Link: {generation}\r\n")?;
    if let Some((id, kind)) = event {
        write!(out, "X-Event: {id}\r\nX-Kind: {}\r\n", kind.label())?;
    }
    write!(
        out,
        "Cache-Control: no-store\r\nContent-Security-Policy: {CSP}\r\n\
        X-Content-Type-Options: nosniff\r\nReferrer-Policy: no-referrer\r\n\
        Cross-Origin-Resource-Policy: same-origin\r\n\r\n"
    )?;
    out.write_all(data)
}

fn handle(input: impl Read, out: impl Write, app: &App, addr: &str, mode: &str) -> io::Result<()> {
    let bad = || io::Error::from(io::ErrorKind::InvalidData);
    let mut r = BufReader::new(input);
    let mut head = (&mut r).take(8192);
    let mut line = String::new();
    head.read_line(&mut line)?;
    let mut parts = line.split_whitespace();
    let method = parts.next().ok_or_else(bad)?;
    let path = parts.next().ok_or_else(bad)?;
    let (mut host, mut api, mut len, mut link) = (false, false, None, None);
    loop {
        let mut l = String::new();
        if head.read_line(&mut l)? == 0 {
            return Err(bad());
        }
        if l == "\r\n" {
            break;
        }
        let (key, value) = l.split_once(':').ok_or_else(bad)?;
        let value = value.trim();
        match key.to_ascii_lowercase().as_str() {
            "host" if !host && value == addr => host = true,
            "host" | "transfer-encoding" => return Err(bad()),
            "origin" if value != format!("http://{addr}") => return Err(bad()),
            "x-low" => api = value == "1",
            "x-link" => link = value.parse::<u64>().ok(),
            "content-length" if len.is_none() => {
                len = Some(value.parse::<usize>().map_err(|_| bad())?)
            }
            "content-length" => return Err(bad()),
            _ => {}
        }
    }
    if !host {
        return Err(bad());
    }
    let generation = app.generation();
    if method == "GET" {
        if let Some((_, mime, data)) = STATIC.iter().find(|(p, _, _)| *p == path) {
            return reply(out, "200 OK", mime, generation, None, data);
        }
        if path == "/Low.html" && mode == "internet" {
            return reply(
                out,
                "200 OK",
                "application/octet-stream",
                generation,
                None,
                portable().as_bytes(),
            );
        }
        if api && path == "/mode" {
            return reply(
                out,
                "200 OK",
                "text/plain",
                generation,
                None,
                mode.as_bytes(),
            );
        }
    }
    if api && mode != "internet" {
        if let ("GET", Some(s)) = (method, path.strip_prefix("/next/")) {
            let id = s.parse().map_err(|_| bad())?;
            return if let Some(e) = app.after(id) {
                reply(
                    out,
                    "200 OK",
                    "application/octet-stream",
                    generation,
                    Some((e.id, e.kind)),
                    &e.data,
                )
            } else {
                reply(out, "204 No Content", "text/plain", generation, None, &[])
            };
        }
        if method == "POST" {
            let kind = match path {
                "/send/packet" => Kind::Packet,
                "/send/signal" => Kind::Signal,
                _ => return Err(bad()),
            };
            let n = len.filter(|n| kind.valid(*n)).ok_or_else(bad)?;
            let id = link.ok_or_else(bad)?;
            if id != generation || generation.is_multiple_of(2) {
                return reply(
                    out,
                    "503 Service Unavailable",
                    "text/plain",
                    generation,
                    None,
                    &[],
                );
            }
            let mut data = vec![0; n];
            r.read_exact(&mut data)?;
            let status = if app.post(id, kind, data).is_ok() {
                "204 No Content"
            } else {
                "503 Service Unavailable"
            };
            return reply(out, status, "text/plain", app.generation(), None, &[]);
        }
    }
    reply(out, "404 Not Found", "text/plain", generation, None, &[])
}

pub fn serve(listener: TcpListener, mode: &'static str, app: Arc<App>) -> io::Result<()> {
    let local = listener.local_addr()?;
    let addr = if local.port() == 80 {
        local.ip().to_string()
    } else {
        local.to_string()
    };
    let workers = Arc::new(AtomicUsize::new(0));
    for connection in listener.incoming() {
        let stream = connection?;
        if workers.load(Ordering::Relaxed) >= MAX_HTTP {
            continue;
        }
        let (app, addr, workers) = (app.clone(), addr.clone(), workers.clone());
        stream.set_read_timeout(Some(Duration::from_secs(15)))?;
        stream.set_write_timeout(Some(Duration::from_secs(15)))?;
        workers.fetch_add(1, Ordering::Relaxed);
        thread::spawn(move || {
            let _ = handle(&stream, &stream, &app, &addr, mode);
            workers.fetch_sub(1, Ordering::Relaxed);
        });
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request(path: &str, headers: &str, mode: &str) -> io::Result<String> {
        let mut out = Vec::new();
        let data = format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:8787\r\n{headers}\r\n");
        handle(
            data.as_bytes(),
            &mut out,
            &App::default(),
            "127.0.0.1:8787",
            mode,
        )?;
        Ok(String::from_utf8(out).unwrap())
    }

    #[test]
    fn internet_ui_serves_assets_but_no_packet_api() {
        for (path, _, data) in STATIC {
            let response = request(path, "", "internet").unwrap();
            assert!(response.starts_with("HTTP/1.1 200"));
            assert!(response.contains("frame-ancestors 'none'"));
            assert!(response.as_bytes().ends_with(data));
        }
        assert!(request("/mode", "X-Low: 1\r\n", "internet")
            .unwrap()
            .ends_with("\r\n\r\ninternet"));
        assert!(request("/next/0", "X-Low: 1\r\n", "internet")
            .unwrap()
            .starts_with("HTTP/1.1 404"));
        assert!(request("/next/0", "X-Low: 1\r\n", "relay-host")
            .unwrap()
            .starts_with("HTTP/1.1 204"));
    }
    #[test]
    fn portable_client_is_complete_and_standalone() {
        let html = portable();
        assert_eq!(html.matches("<script>").count(), 7);
        assert_eq!(html.matches("</script>").count(), 7);
        assert!(!html.contains("<script defer"));
        assert!(!html.contains("rel=\"stylesheet\""));
        assert!(html.contains(include_str!("low.css")));
        assert!(html.contains(include_str!("app.js")));
        assert!(html.contains(include_str!("storage.js")));
        assert!(html.contains(include_str!("home.js")));
        assert!(html.contains(include_str!("requests.js")));
        assert!(html.contains(include_str!("relay-media.js")));
        assert!(html.contains(r#"id="callRoute""#));
        assert!(html.contains(r#"id="lookupForm""#));
        assert!(html.contains(r#"id="rememberMe""#));
        assert!(html.contains(r#"id="authForm""#));
        assert!(html.contains(r#"id="reconnect""#));
        assert!(html.contains("connect-src https://ppng.io;"));
        assert!(html.contains(r#"id="webRelay""#));
        assert!(html.contains(r#"id="joinCode" type="password""#));
        assert!(request("/", "", "internet")
            .unwrap()
            .contains("connect-src 'self' https://ppng.io;"));
        assert!(html.find("</main>").unwrap() < html.find("<script>").unwrap());
        assert!(request("/Low.html", "", "internet")
            .unwrap()
            .ends_with(&html));
    }
    #[test]
    fn prevent_stale_posts_and_reject_invalid_lengths() {
        let post = |mode: &str, len: usize| {
            let req = format!(
                "POST /send/packet HTTP/1.1\r\nHost: 127.0.0.1:8787\r\nX-Low: 1\r\nX-Link: 1\r\nContent-Length: {len}\r\n\r\n"
            );
            let mut out = Vec::new();
            handle(
                req.as_bytes(),
                &mut out,
                &App::default(),
                "127.0.0.1:8787",
                mode,
            )?;
            Ok::<_, io::Error>(String::from_utf8(out).unwrap())
        };
        assert!(post("relay-guest", 64).unwrap().starts_with("HTTP/1.1 503"));
        assert!(post("internet", 64).unwrap().starts_with("HTTP/1.1 404"));
        assert!(post("lan-host", 28).is_err());
        assert!(post("relay-host", crate::peer::MAX_PACKET + 1).is_err());
    }

    #[test]
    fn require_local_host_and_api_header() {
        assert!(request("/mode", "", "lan-host")
            .unwrap()
            .starts_with("HTTP/1.1 404"));
        assert!(request("/mode", "Host: fake\r\n", "internet").is_err());
        assert!(request("/mode", "Origin: https://example.org\r\n", "internet").is_err());
        assert!(request("/mode", &"x".repeat(9000), "internet").is_err());
    }
}
