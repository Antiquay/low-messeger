# Low

A one-to-one Rust messenger for Windows, Void Linux and Arch Linux. Talk across different networks, send photos and videos, make voice or video calls, and share a screen. The terminal-style interface runs in your desktop browser. Both friends must have Low open at the same time.

## Quick start without installing Rust

Both people [download the ZIP](https://github.com/Antiquay/low-messeger/archive/refs/heads/main.zip), extract it and open **Low.html** in a recent desktop browser. On Linux you can press **Ctrl+O** in your browser and choose the file. Keep both tabs open. Check for **relay chat** on the first screen to confirm you have the new version.

### If you get “Couldn’t connect” after pasting a reply

1. Both of you choose **relay chat**. You can also start here without making an invite first.
2. One person chooses **create relay code** and then **copy code**. Send the entire code privately to your friend. **It contains the encryption key.** Anyone with it could join or impersonate a friend.
3. Within four minutes, the other person pastes the code into the box under **Already have your friend’s code?** and selects **join with code**. There is no reply to send back.
4. When **connected** appears, type a message or use **+ media**. If the code expires, both people should start over with a fresh code.

Relay chat sends encrypted messages, photos, videos and call setup through the public [Piping Server](https://github.com/nwtgck/piping-server) at `ppng.io` over HTTPS. Both networks need access to that service. It requires no account and can be unavailable or blocked. Low contacts it only when you create or join a relay code. The service can see IP addresses, a random room ID, timing and transfer sizes. Low keeps the key out of relay requests. Live voice, video and shared screens use WebRTC and may still require [TURN](https://webrtc.org/getting-started/turn-server). If a call fails, Relay chat stays available while the HTTPS connection works.

### About the portable file

The Rust app can regenerate this file with `cargo run --release -- export Low.html` in a location where the output does not already exist. You can also use **save Low for a friend** in the running Internet UI. If browser policy restricts local files, use the Rust app below. The Rust executable is required for LAN and optional Low TCP relay modes.

## Run the Rust app

Install stable Rust with Cargo and a desktop browser with WebRTC and Web Crypto. For a Windows MSVC build, install the Visual Studio C++ build tools and Windows SDK. On Linux, install a C linker. Low has no external Cargo or JavaScript dependencies.

Extract the source ZIP. Open a terminal in the folder containing `Cargo.toml` and run

```sh
cargo run --release
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) on **your own** computer. Each person uses their own local address. Keep the terminal and browser tab open.

You can also build once with `cargo build --release --offline`. The app and its UI are embedded in a single executable. Launch `./target/release/low` on Linux or `.\target\release\low.exe` in Windows PowerShell. Use `--help` to see the modes. Set `LOW_UI` to choose a different loopback port if 8787 is occupied.

## Connect directly over the Internet

1. **Host** selects **create invite** and sends the encrypted invite to the friend as text or as `invite.low`. Use the file option if an app cuts off long text.
2. **Host** shares the separate 64-digit private key through a trusted, authenticated private channel. Never publish that key. Avoid sending a screenshot of the whole setup screen.
3. **Friend** selects **join with invite**, enters the key and pastes the invite or opens its file. Select **create reply** and send back the reply text or `reply.low` right away.
4. **Host** pastes the reply or opens its file and selects **connect**. Both tabs should show **connected**. Exchange a test message.

No account, shared Wi-Fi or manual port forwarding is required to exchange invitations. Invite mode needs a working direct WebRTC route or a TURN service. Reloading or disconnecting ends the Internet session. To reconnect, make a **new** invite with a fresh key. Keep the invitation and reply private and delete downloaded copies when done.

### If the connection fails

- **Cannot decrypt** — check the complete key and both text blocks. Only the matching host tab can apply a reply. Try the file buttons.
- **No route or call timeout** — go to **settings → WebRTC routing** before pairing. The default [Cloudflare public STUN service](https://developers.cloudflare.com/realtime/sfu/get-started/connection-patterns/) helps discover an address. Replace or clear that address if needed. STUN cannot relay traffic.
- **Restricted Wi-Fi, mobile data or carrier NAT** — use an [authenticated TURN service](https://webrtc.org/getting-started/turn-server). Enter the TURN URLs your provider gives you, one per line, plus its temporary username and credential. For example, a provider may offer `turns:turn.example.org:5349?transport=tcp`. This example is a placeholder. Use the actual provider URL and credentials, never the provider’s administrative secret. Configure both endpoints and start a fresh invite. Low includes no hosted TURN account.
- **Want to avoid direct IP sharing** — both people should enable **Use TURN only** before pairing. Low then skips the configured STUN discovery service and requires relay candidates. If no relay candidate is available, setup stops.
- **No TURN and no direct path** — both people can select **relay chat** for messages and files. A self-hosted Low TCP relay is also available.

### Chat and calls

Send text with Enter or choose **+ media** for PNG, JPEG, GIF, WebP, MP4, WebM or Ogg video up to 32 MiB. Playback depends on each browser’s codecs. A local sent message means the app queued or wrote the data. There are no read receipts or offline delivery.

Select **/voice** or **/video**. The caller grants device permission and the friend explicitly accepts or declines. Select **/share** during a call to replace outgoing video with a chosen window or screen. Microphone audio continues. System audio is excluded. Stop sharing to return to camera video or voice only. On Wayland, use a working PipeWire and desktop screen capture portal. In Settings, choose mint, amber, ice or paper.

## Optional Low TCP relay

This is a separate route for people who can run a server both clients can reach. It works for chat, files and encrypted call setup when both users can only make outbound TCP connections. Audio, video and shared screens use WebRTC, with the same optional STUN and TURN settings as above. A Low TCP relay cannot act as a TURN server.

On a server you control, run the following command and make its TCP listening port reachable from the two clients only. The relay has no web interface. Do not expose the clients’ local UI ports.

```sh
cargo run --release -- relay 0.0.0.0:47871
```

The relay prints a random 32-character room code. Replace `relay.example.org:47871` and `ROOM` in the next commands with the actual reachable server and code. Each person runs one command on their own computer.

```sh
# Host
cargo run --release -- host relay.example.org:47871 ROOM

# Friend
cargo run --release -- join relay.example.org:47871 ROOM
```

The two roles may connect in either order. The **host’s computer** prints a separate 64-character private key. Both users enter this key in their local browsers. Keep it off the relay. The clients retry dropped TCP connections while running. Allow a few seconds for the two tabs to confirm their keys. Check the terminals if a room is busy or a code is rejected.

The relay accepts one pair at a time. Restart it to rotate the room code. The room code is a routing token transmitted in clear text. It may also appear in shell history or the process list. Anyone who obtains it can interfere with pairing. Restrict access at the server firewall. The included relay is designed for a small private deployment.

## LAN without Internet services

For two computers on a trusted local network, the host runs `cargo run --release -- lan`. The friend runs the following command with the actual LAN address and 16-character connection code from the host terminal.

```sh
cargo run --release -- 192.168.1.12:47870 0123456789abcdef
```

Both people enter the host’s separate private key in their own browsers. LAN mode uses no configured external ICE servers. The host listens on TCP 47870 by default. Allow access only from the friend on the local network. Do not forward the LAN listener to the Internet. On a multi-interface host, use `low lan 192.168.1.12:47870` with the correct local address.

## Privacy and limitations

- The Internet invite and reply are authenticated and encrypted with AES-256-GCM in the browsers. They contain WebRTC connection descriptions including candidate addresses. The user shares the private key separately. Only the theme is deliberately persisted by the app.
- Messages, files and call setup are encrypted in the browser in all modes. WebRTC also encrypts its [data channels](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels) and live streams. The optional Low relay forwards traffic in memory without receiving the content key. It has no chat database.
- Direct connections can expose your IP to the other person. STUN sees the connecting IP. TURN and other relay operators can observe traffic timing, addresses and sizes. Low uses the configured STUN server for WebRTC discovery when creating or joining an invite and when starting or accepting calls in relay modes, unless you choose **Use TURN only**. No third-party analytics, scripts or fonts are loaded.
- The Internet chat retains up to 100 displayed entries or 128 MiB in the tab. LAN and TCP relay clients also retain up to 500 encrypted events or roughly 128 MiB in local Rust process memory. **Lock** reloads the tab in these modes. Stop the local process with Ctrl+C to discard the Rust history. Close the browser tab as well.
- Someone with the key can read captured application ciphertext. The replay check is bounded and scoped to the current tab. Clipboard history, downloaded files, terminal scrollback, browser extensions, operating system records and recipient recordings are outside Low’s control. This project has not received an independent security audit.

## Verification

Run the Rust checks in the source folder.

```sh
cargo fmt --check
cargo test --locked --offline
cargo clippy --all-targets --offline -- -D warnings
```

Additional integration checks are separate from the app build.

- **JavaScript** — with Node 20 or newer, run `node tests/run.mjs` for crypto, framing and a two-tab simulation. It includes a failed direct route, an in-memory HTTPS relay, wrong codes, file integrity, device cleanup and chat after a failed call.
- **TCP** — run `cargo build --offline` then `python3 tests/loopback.py` (Windows `py tests/loopback.py`). The script chooses temporary local ports and checks the Internet UI, LAN and two outbound clients using a relay.
- **Browser** — open `tests/browser.html` in a recent browser and press **Run checks**. If your browser restricts local files, serve the source directory temporarily on loopback with `python3 -m http.server 8800 --bind 127.0.0.1` and use [the local test page](http://127.0.0.1:8800/tests/browser.html). The test negotiates WebRTC locally, sends synthetic video and checks a file transfer without accessing a microphone or camera.
- **Live HTTPS relay** — the separate **Test ppng.io** button on the browser test page sends only encrypted sample data through the public service. It checks code verification and transfers in both directions on the current network.
- **Two networks** — pair using separate connections, for example home Wi-Fi and an allowed mobile hotspot. Check chat in both directions, a photo, a video, call decline, voice, video, screen sharing and chat after hangup. Repeat with authenticated TURN and relay-only enabled on both computers. Also try Relay chat with a fresh code.
