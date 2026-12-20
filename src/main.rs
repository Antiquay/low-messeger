mod peer;
mod relay;
mod ui;

use std::{
    env,
    io::{self, ErrorKind},
    net::{TcpListener, UdpSocket},
    sync::Arc,
    thread,
};

const HELP: &str = "\
Low  /  one-to-one messenger

  low                                  Internet invite or Relay chat in your browser
  low export [FILE]                    Save a standalone Internet client (Low.html)
  low lan [BIND_IP:PORT]               Host on your own local network
  low IP[:PORT] CODE                   Join a LAN host
  low relay [BIND_IP:PORT]             Run a two-person TCP relay, no UI
  low host SERVER:PORT ROOM            Create a chat through a Low relay
  low join SERVER:PORT ROOM            Join the same relay room

Default ports are 8787 for the local UI, 47870 for LAN and 47871 for a relay.
LOW_UI overrides the loopback UI port. Never give the private key to the relay.
A Low relay forwards chat and call setup. For restricted media paths use TURN
in Settings. For one-code Relay chat, both friends open Low and choose relay chat.";

#[derive(Debug, PartialEq)]
enum Command {
    Internet,
    Export(String),
    Lan(String),
    Direct(String, String),
    Relay(String),
    Client {
        host: bool,
        address: String,
        room: String,
    },
    Help,
}

fn usage(s: &str) -> io::Error {
    io::Error::new(ErrorKind::InvalidInput, s)
}
fn is_hex(s: &str, len: usize) -> bool {
    s.len() == len && s.bytes().all(|c| c.is_ascii_hexdigit())
}

impl Command {
    fn parse(args: &[String]) -> io::Result<Self> {
        Ok(match args {
            [] => Self::Internet,
            [s] if s == "export" => Self::Export("Low.html".into()),
            [s, path] if s == "export" => Self::Export(path.clone()),
            [s] if matches!(s.as_str(), "help" | "--help" | "-h") => Self::Help,
            [s] if s == "lan" => Self::Lan("0.0.0.0:47870".into()),
            [s, bind] if s == "lan" => Self::Lan(bind.clone()),
            [s] if s == "relay" => Self::Relay("0.0.0.0:47871".into()),
            [s, bind] if s == "relay" => Self::Relay(bind.clone()),
            [verb, address, room] if matches!(verb.as_str(), "host" | "join") => {
                if !is_hex(room, 32) {
                    return Err(usage(
                        "Expected the 32-digit hex room code printed by low relay.",
                    ));
                }
                Self::Client {
                    host: verb == "host",
                    address: peer::address(address, 47871)?,
                    room: room.to_ascii_lowercase(),
                }
            }
            [address, code] if is_hex(code, 16) => {
                Self::Direct(peer::address(address, 47870)?, code.to_ascii_lowercase())
            }
            _ => return Err(usage("Invalid command. Run low --help for examples.")),
        })
    }

    fn mode(&self) -> &'static str {
        match self {
            Self::Internet => "internet",
            Self::Lan(_) => "lan-host",
            Self::Direct(..) => "lan-guest",
            Self::Client { host: true, .. } => "relay-host",
            Self::Client { host: false, .. } => "relay-guest",
            _ => unreachable!("only clients have a web UI"),
        }
    }
}

#[cfg(windows)]
fn fill_random(bytes: &mut [u8]) -> io::Result<()> {
    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptGenRandom(h: *mut std::ffi::c_void, p: *mut u8, n: u32, flags: u32) -> i32;
    }
    // BCRYPT_USE_SYSTEM_PREFERRED_RNG accepts a null handle.
    let result = unsafe {
        BCryptGenRandom(
            std::ptr::null_mut(),
            bytes.as_mut_ptr(),
            bytes.len() as u32,
            2,
        )
    };
    if result == 0 {
        Ok(())
    } else {
        Err(io::Error::other("Windows RNG failed"))
    }
}

#[cfg(not(windows))]
fn fill_random(bytes: &mut [u8]) -> io::Result<()> {
    use std::io::Read;
    std::fs::File::open("/dev/urandom")?.read_exact(bytes)
}

fn random_hex<const N: usize>() -> io::Result<String> {
    use std::fmt::Write;
    let mut bytes = [0; N];
    fill_random(&mut bytes)?;
    let mut hex = String::with_capacity(2 * N);
    for byte in bytes {
        write!(hex, "{byte:02x}").unwrap();
    }
    Ok(hex)
}

fn print_key() -> io::Result<()> {
    println!("Private key for both browsers. Share separately in a trusted channel.");
    println!("{}", random_hex::<32>()?);
    Ok(())
}

fn run() -> io::Result<()> {
    let cmd = Command::parse(&env::args().skip(1).collect::<Vec<_>>())?;
    match cmd {
        Command::Help => {
            println!("{HELP}");
            return Ok(());
        }
        Command::Export(path) => {
            use std::io::Write;
            let mut file = std::fs::File::create_new(&path)?;
            file.write_all(ui::portable().as_bytes())?;
            println!("Saved {path}. Open it in your browser or share it with a friend.");
            return Ok(());
        }
        Command::Relay(bind) => return relay::run(TcpListener::bind(bind)?),
        _ => {}
    }
    let port = env::var("LOW_UI")
        .unwrap_or_else(|_| "8787".into())
        .parse::<u16>()
        .map_err(|_| usage("LOW_UI must be a port number."))?;
    let ui = TcpListener::bind(("127.0.0.1", port)).map_err(|e| {
        let tip = if e.kind() == ErrorKind::AddrInUse {
            "Change LOW_UI or close the other instance."
        } else {
            "For Internet mode, you can also use low export."
        };
        io::Error::new(
            e.kind(),
            format!("Cannot open the local UI on port {port}. {e}. {tip}"),
        )
    })?;
    let mode = cmd.mode();
    let app = Arc::new(peer::App::default());
    let net = app.clone();
    match cmd {
        Command::Internet => {
            println!(
                "Low / Internet. Open the link below. Use an invite or choose Relay chat on both devices."
            );
        }
        Command::Lan(bind) => {
            let listener = TcpListener::bind(bind)?;
            let addr = listener.local_addr()?;
            let address = if addr.ip().is_unspecified() {
                UdpSocket::bind("0.0.0.0:0")
                    .and_then(|u| {
                        u.connect("192.0.2.1:9")?;
                        Ok(u.local_addr()?.ip().to_string())
                    })
                    .unwrap_or_else(|_| "HOST_IP".into())
            } else {
                match addr.ip() {
                    std::net::IpAddr::V6(ip) => format!("[{ip}]"),
                    ip => ip.to_string(),
                }
            };
            let code = random_hex::<8>()?;
            print_key()?;
            println!("LAN / Friend runs low {address}:{} {code}", addr.port());
            thread::spawn(move || peer::listen(listener, &net, &code));
        }
        Command::Direct(addr, code) => {
            thread::spawn(move || peer::connect(&addr, &code, false, &net));
        }
        Command::Client {
            host,
            address,
            room,
        } => {
            if host {
                print_key()?;
                println!("Relay / Friend runs low join {address} {room}");
            }
            thread::spawn(move || peer::connect(&address, &relay::hello(host, &room), true, &net));
        }
        _ => unreachable!(),
    }
    println!("Open http://{} in one browser tab", ui.local_addr()?);
    if mode != "internet" {
        peer::heartbeat(app.clone());
    }
    ui::serve(ui, mode, app)
}

fn main() -> std::process::ExitCode {
    if let Err(e) = run() {
        eprintln!("Low / {e}");
        std::process::ExitCode::FAILURE
    } else {
        std::process::ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(args: &[&str]) -> io::Result<Command> {
        Command::parse(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }
    #[test]
    fn internet_is_default() {
        assert_eq!(parse(&[]).unwrap(), Command::Internet);
        assert_eq!(parse(&["lan"]).unwrap().mode(), "lan-host");
        assert_eq!(
            parse(&["127.0.0.1", "0123456789abcdef"]).unwrap().mode(),
            "lan-guest"
        );
    }
    #[test]
    fn reject_invalid_codes() {
        assert!(parse(&["join", "server", "123"]).is_err());
        assert!(parse(&["127.0.0.1", "abcdefghijklmnop"]).is_err());
        assert!(parse(&["host", "example.com", &"G".repeat(32)]).is_err());
    }
    #[test]
    fn relay_uses_separate_roles() {
        for (verb, mode) in [("host", "relay-host"), ("join", "relay-guest")] {
            assert_eq!(
                parse(&[verb, "example.org:443", &"A".repeat(32)])
                    .unwrap()
                    .mode(),
                mode
            );
        }
    }
    #[test]
    fn os_random_keys() {
        let key = random_hex::<32>().unwrap();
        assert!(is_hex(&key, 64));
        assert_ne!(key, random_hex::<32>().unwrap());
    }
}
