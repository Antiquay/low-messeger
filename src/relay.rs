//! Single-room TCP rendezvous. No HTTP, storage, outbound dialing or content
//! keys on the relay. The room code selects a pair, it does not secure chat.
use crate::random_hex;
use std::{
    io::{self, Read, Write},
    net::{Shutdown, TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};

const MAGIC: &[u8; 4] = b"LOW1";
const WAIT: Duration = Duration::from_secs(35);

pub fn hello(host: bool, room: &str) -> String {
    format!("LOW1{}{room}", if host { 'H' } else { 'G' })
}

fn identify(mut reader: impl Read, room: &str) -> io::Result<bool> {
    let mut request = [0; 37];
    reader.read_exact(&mut request)?;
    if &request[..4] == MAGIC && &request[5..] == room.as_bytes() {
        match request[4] {
            b'H' => return Ok(true),
            b'G' => return Ok(false),
            _ => {}
        }
    }
    Err(io::ErrorKind::PermissionDenied.into())
}

struct Waiting {
    stream: TcpStream,
    host: bool,
    since: Instant,
}

impl Waiting {
    fn alive(&self) -> bool {
        if self.since.elapsed() >= WAIT || self.stream.set_nonblocking(true).is_err() {
            return false;
        }
        // While waiting for the other role the client should send nothing.
        let idle =
            matches!(self.stream.peek(&mut [0]), Err(e) if e.kind() == io::ErrorKind::WouldBlock);
        self.stream.set_nonblocking(false).is_ok() && idle
    }
}

// Keep routing independent of the listener. Both clients must receive the
// successful handshake before either can receive any bytes from its peer.
fn route<R: Read + Send, W: Write + Send>(
    (mut a_in, mut a_out): (R, W),
    (mut b_in, mut b_out): (R, W),
    shutdown: impl Fn() + Sync,
) -> io::Result<()> {
    a_out.write_all(b"OK")?;
    b_out.write_all(b"OK")?;
    thread::scope(|scope| {
        scope.spawn(|| {
            let _ = io::copy(&mut a_in, &mut b_out);
            shutdown();
        });
        let _ = io::copy(&mut b_in, &mut a_out);
        shutdown();
    });
    Ok(())
}

fn bridge(a: TcpStream, b: TcpStream) -> io::Result<()> {
    for s in [&a, &b] {
        s.set_nodelay(true)?;
        s.set_read_timeout(Some(Duration::from_secs(90)))?;
        s.set_write_timeout(Some(Duration::from_secs(30)))?;
    }
    route((&a, &a), (&b, &b), || {
        // Either peer dropping must wake both copy loops and free the room.
        let _ = a.shutdown(Shutdown::Both);
        let _ = b.shutdown(Shutdown::Both);
    })
}

pub fn run(listener: TcpListener) -> io::Result<()> {
    let room = random_hex::<16>()?;
    let bind = listener.local_addr()?;
    println!("Low relay listening on {bind}");
    println!("Room {room}");
    println!("Replace SERVER with the reachable hostname or IP.");
    println!("low host SERVER:{} {room}", bind.port());
    println!("low join SERVER:{} {room}", bind.port());
    println!("One pair. Restart to rotate this room. Keep private keys off this machine.");
    let mut pending: Option<Waiting> = None;
    let mut active: Option<thread::JoinHandle<()>> = None;
    for stream in listener.incoming() {
        let mut stream = stream?;
        stream.set_read_timeout(Some(Duration::from_secs(3)))?;
        stream.set_write_timeout(Some(Duration::from_secs(3)))?;
        let Ok(host) = identify(&stream, &room) else {
            let _ = stream.write_all(b"NO");
            continue;
        };
        if active.as_ref().is_some_and(|handle| !handle.is_finished()) {
            let _ = stream.write_all(b"IN");
            continue;
        }
        if let Some(other) = pending.take().filter(Waiting::alive) {
            if other.host == host {
                let _ = stream.write_all(b"IN");
                pending = Some(other);
                continue;
            }
            active = Some(thread::spawn(move || {
                let _ = bridge(other.stream, stream);
            }));
        } else {
            pending = Some(Waiting {
                stream,
                host,
                since: Instant::now(),
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn relay_is_bidirectional_and_byte_transparent() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        let outgoing = vec![0xc7; 1_024_351];
        let incoming = [0, 0x7f, 0x02, 0x04, 0xff, 0x80];
        let mut a = Vec::new();
        let mut b = Vec::new();
        let closed = AtomicUsize::new(0);
        route(
            (outgoing.as_slice(), &mut a),
            (incoming.as_slice(), &mut b),
            || {
                closed.fetch_add(1, Ordering::Relaxed);
            },
        )
        .unwrap();
        assert_eq!(&a[..2], b"OK");
        assert_eq!(&b[..2], b"OK");
        assert_eq!(&a[2..], incoming);
        assert_eq!(&b[2..], outgoing);
        assert_eq!(closed.load(Ordering::Relaxed), 2);
    }

    #[test]
    fn preface_checks_room_role_and_version() {
        let code = "42".repeat(16);
        for host in [true, false] {
            let msg = hello(host, &code);
            let mut reader = msg.as_bytes();
            assert_eq!(identify(&mut reader, &code).unwrap(), host);
            assert!(reader.is_empty());
            assert!(identify(msg.as_bytes(), &"00".repeat(16)).is_err());
            assert!(identify(&msg.as_bytes()[..36], &code).is_err());
            for bad in ["LOW1?", "LOW2H"] {
                assert!(identify(format!("{bad}{code}").as_bytes(), &code).is_err());
            }
        }
    }
}
