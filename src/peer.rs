//! Transport for LAN and optional server-assisted chats. Rust handles opaque
//! browser ciphertext only. The direct Internet path stays inside WebRTC.
use crate::usage;
use std::{
    collections::VecDeque,
    io::{self, Read, Write},
    net::{IpAddr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs},
    sync::{Arc, Mutex},
    thread,
    time::Duration,
};

pub const MAX_PACKET: usize = 32 * 1024 * 1024 + 29;
const MAX_SIGNAL: usize = 256 * 1024;
const MAX_HISTORY: usize = 4 * MAX_PACKET;
const HEARTBEAT: [u8; 5] = [2, 0, 0, 0, 0];

pub fn address(input: &str, port: u16) -> io::Result<String> {
    if let Ok(ip) = input.parse::<IpAddr>() {
        return Ok(SocketAddr::new(ip, port).to_string());
    }
    if let Ok(socket) = input.parse::<SocketAddr>() {
        if socket.port() > 0 {
            return Ok(socket.to_string());
        }
    }
    let (host, port) = match input.split_once(':') {
        Some((host, digits)) => (host, digits.parse::<u16>().unwrap_or(0)),
        None => (input, port),
    };
    if host.is_empty()
        || host.len() > 253
        || port == 0
        || !host
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-'))
    {
        return Err(usage(
            "Use a hostname or IP address, optionally followed by :port.",
        ));
    }
    Ok(format!("{host}:{port}"))
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Packet,
    Signal,
    Mine,
    Spent,
}

impl Kind {
    pub fn label(self) -> &'static str {
        match self {
            Self::Packet => "packet",
            Self::Signal => "signal",
            Self::Mine => "mine-packet",
            Self::Spent => "spent",
        }
    }
    pub fn valid(self, len: usize) -> bool {
        // AES-GCM IV + tag + at least the content type byte.
        let max = match self {
            Self::Packet => MAX_PACKET,
            Self::Signal => MAX_SIGNAL,
            _ => return false,
        };
        (29..=max).contains(&len)
    }
}

#[derive(Clone, Debug)]
pub struct Event {
    pub id: u64,
    pub kind: Kind,
    pub data: Arc<Vec<u8>>,
}

#[derive(Default)]
struct History {
    last: u64,
    bytes: usize,
    items: VecDeque<Event>,
}

impl History {
    fn add(&mut self, kind: Kind, data: Vec<u8>) {
        self.last += 1;
        self.bytes += data.len();
        self.items.push_back(Event {
            id: self.last,
            kind,
            data: Arc::new(data),
        });
        while self.bytes > MAX_HISTORY || self.items.len() > 500 {
            self.bytes -= self.items.pop_front().unwrap().data.len();
        }
    }
    fn after(&mut self, id: u64) -> Option<Event> {
        let first = self.items.front()?.id;
        let next = id.saturating_add(1).max(first);
        let event = self.items.get_mut(usize::try_from(next - first).ok()?)?;
        let copy = event.clone();
        // Loading old messages must never ring an old call again.
        if event.kind == Kind::Signal {
            self.bytes -= event.data.len();
            event.kind = Kind::Spent;
            event.data = Arc::default();
        }
        Some(copy)
    }
    fn discard_signals(&mut self) {
        for event in &mut self.items {
            if event.kind == Kind::Signal {
                self.bytes -= event.data.len();
                event.kind = Kind::Spent;
                event.data = Arc::default();
            }
        }
    }
}

fn invalid() -> io::Error {
    io::Error::from(io::ErrorKind::InvalidData)
}

fn send(mut w: impl Write, kind: Kind, data: &[u8]) -> io::Result<()> {
    if !kind.valid(data.len()) {
        return Err(invalid());
    }
    w.write_all(&[u8::from(kind == Kind::Signal)])?;
    w.write_all(&(data.len() as u32).to_be_bytes())?;
    w.write_all(data)
}

fn receive(mut r: impl Read) -> io::Result<(Kind, Vec<u8>)> {
    loop {
        let mut h = [0; 5];
        r.read_exact(&mut h)?;
        if h == HEARTBEAT {
            continue;
        }
        let kind = match h[0] {
            0 => Kind::Packet,
            1 => Kind::Signal,
            _ => return Err(invalid()),
        };
        let n = u32::from_be_bytes(h[1..].try_into().unwrap()) as usize;
        if !kind.valid(n) {
            return Err(invalid());
        }
        let mut data = vec![0; n];
        r.read_exact(&mut data)?;
        return Ok((kind, data));
    }
}

#[derive(Default)]
pub struct App {
    history: Mutex<History>,
    peer: Mutex<Option<TcpStream>>,
    generation: std::sync::atomic::AtomicU64,
}

impl App {
    // Odd generations identify a live TCP connection. The UI can end stale
    // calls even when a reconnect occurs between successive polls.
    pub fn generation(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::Acquire)
    }

    pub fn after(&self, id: u64) -> Option<Event> {
        self.history.lock().unwrap().after(id)
    }

    pub fn post(&self, generation: u64, kind: Kind, data: Vec<u8>) -> io::Result<()> {
        let mut peer = self.peer.lock().unwrap();
        let Some(stream) = peer.as_mut().filter(|_| generation == self.generation()) else {
            return Err(io::ErrorKind::NotConnected.into());
        };
        if let Err(e) = send(&mut *stream, kind, &data) {
            let _ = stream.shutdown(Shutdown::Both);
            return Err(e);
        }
        if kind == Kind::Packet {
            self.history.lock().unwrap().add(Kind::Mine, data);
        }
        Ok(())
    }

    fn session(&self, stream: TcpStream) -> io::Result<()> {
        stream.set_read_timeout(Some(Duration::from_secs(75)))?;
        stream.set_write_timeout(Some(Duration::from_secs(30)))?;
        stream.set_nodelay(true)?;
        *self.peer.lock().unwrap() = Some(stream.try_clone()?);
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Release);
        println!("Peer connected");
        while let Ok((kind, data)) = receive(&stream) {
            self.history.lock().unwrap().add(kind, data);
        }
        let _ = stream.shutdown(Shutdown::Both);
        self.generation
            .fetch_add(1, std::sync::atomic::Ordering::Release);
        *self.peer.lock().unwrap() = None;
        self.history.lock().unwrap().discard_signals();
        println!("Peer disconnected");
        Ok(())
    }
}

pub fn heartbeat(app: Arc<App>) {
    thread::spawn(move || loop {
        thread::sleep(Duration::from_secs(15));
        if let Ok(mut peer) = app.peer.try_lock() {
            if let Some(stream) = peer.as_mut() {
                if stream.write_all(&HEARTBEAT).is_err() {
                    let _ = stream.shutdown(Shutdown::Both);
                }
            }
        }
    });
}

pub fn listen(listener: TcpListener, app: &App, code: &str) {
    for mut stream in listener.incoming().flatten() {
        let mut bytes = [0; 16];
        if stream
            .set_read_timeout(Some(Duration::from_secs(4)))
            .is_ok()
            && stream.read_exact(&mut bytes).is_ok()
            && bytes == code.as_bytes()
            && stream.write_all(b"OK").is_ok()
        {
            let _ = app.session(stream);
        }
    }
}

fn dial(address: &str, hello: &str, relay: bool) -> io::Result<TcpStream> {
    let mut last = io::Error::new(io::ErrorKind::NotFound, "No address found");
    for addr in address.to_socket_addrs()? {
        match TcpStream::connect_timeout(&addr, Duration::from_secs(5)) {
            Ok(mut stream) => {
                let wait = if relay { 45 } else { 6 };
                stream.set_read_timeout(Some(Duration::from_secs(wait)))?;
                stream.set_write_timeout(Some(Duration::from_secs(5)))?;
                stream.write_all(hello.as_bytes())?;
                let mut status = [0; 2];
                stream.read_exact(&mut status)?;
                match &status {
                    b"OK" => return Ok(stream),
                    b"NO" => return Err(usage("Room code rejected. Check the relay terminal.")),
                    b"IN" => {
                        return Err(usage("That relay role is busy. Use one host and one join."))
                    }
                    _ => return Err(invalid()),
                }
            }
            Err(e) => last = e,
        }
    }
    Err(last)
}

pub fn connect(address: &str, hello: &str, relay: bool, app: &App) {
    let mut last_error = String::new();
    println!("Connecting to {address} and waiting for the other person…");
    loop {
        match dial(address, hello, relay) {
            Ok(stream) => {
                last_error.clear();
                let _ = app.session(stream);
            }
            Err(e) => {
                let message = e.to_string();
                if message != last_error && e.kind() != io::ErrorKind::UnexpectedEof {
                    eprintln!("Low / {message} Retrying…");
                    last_error = message;
                }
            }
        }
        thread::sleep(Duration::from_secs(2));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn hostnames_and_addresses() {
        for (addr, expected) in [
            ("example.org", "example.org:47871"),
            ("example.org:80", "example.org:80"),
            ("::1", "[::1]:47871"),
            ("[::1]:1000", "[::1]:1000"),
            ("127.0.0.1:8787", "127.0.0.1:8787"),
        ] {
            assert_eq!(address(addr, 47871).unwrap(), expected);
        }
        for bad in ["", "foo:0", "a:65536", "http://host", "bad host", "x:y"] {
            assert!(address(bad, 47871).is_err());
        }
    }

    #[test]
    fn consecutive_frames_and_heartbeat() {
        let mut wire = Vec::new();
        let frames = [
            (Kind::Packet, 64),
            (Kind::Signal, 4096),
            (Kind::Packet, MAX_PACKET),
        ];
        for (kind, len) in frames {
            wire.extend(HEARTBEAT);
            send(&mut wire, kind, &vec![5; len]).unwrap();
        }
        let mut input = wire.as_slice();
        for (kind, len) in frames {
            let (name, data) = receive(&mut input).unwrap();
            assert_eq!(name, kind);
            assert_eq!(data.len(), len);
            assert!(data.iter().all(|v| *v == 5));
        }
        assert!(input.is_empty());
    }

    #[test]
    fn reject_invalid_frames() {
        for header in [
            [0, 0, 0, 0, 28],
            [1, 0, 5, 0, 0],
            [0, 255, 255, 255, 255],
            [2, 0, 0, 0, 32],
            [0, 0, 0, 0, 64],
        ] {
            assert!(receive(header.as_slice()).is_err());
        }
        assert!(!Kind::Signal.valid(MAX_SIGNAL + 1));
        assert!(!Kind::Packet.valid(MAX_PACKET + 1));
        assert!(!Kind::Mine.valid(30));
    }

    #[test]
    fn eviction_and_one_shot_signals() {
        let mut h = History::default();
        for _ in 0..510 {
            h.add(Kind::Packet, vec![1; 64]);
        }
        assert_eq!(h.after(0).unwrap().id, 11);
        assert_eq!(h.after(509).unwrap().id, 510);
        assert!(h.after(510).is_none());
        assert_eq!(h.bytes, 500 * 64);
        h.add(Kind::Signal, vec![3; 100]);
        assert_eq!(h.after(510).unwrap().kind, Kind::Signal);
        assert_eq!(h.after(510).unwrap().kind, Kind::Spent);
        assert_eq!(h.bytes, 499 * 64);
        h.add(Kind::Signal, vec![3; 100]);
        h.discard_signals();
        assert_eq!(h.after(511).unwrap().kind, Kind::Spent);
        assert_eq!(h.bytes, 498 * 64);
    }
}
