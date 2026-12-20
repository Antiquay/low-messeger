# Low

A one-to-one Rust messenger for Windows, Void Linux and Arch Linux. Talk across different networks, send photos and videos, make voice or video calls, and share a screen. The terminal-style interface runs in your desktop browser. Both friends must have Low open at the same time.

## [Open Low in your browser](https://antiquay.github.io/low-messeger/)

1. Both of you open [antiquay.github.io/low-messeger](https://antiquay.github.io/low-messeger/) in a regular browser window. No installation, IP address or GitHub login is needed.
2. Choose **create account**, pick a nickname and an **@id**, and enter a unique local password of at least 10 characters. A profile picture is optional. Keep the password to yourself. Low has no password reset.
3. If this is your own trusted device, check **Remember me on this device**. Low will reopen your account in this browser without asking for your password. **Sign out** removes that saved login. You can change this in **settings**.
4. The person receiving the first message turns on **Receive @id requests** under **Chats** and keeps Low open at the chat list.
5. The other person clicks **+ new chat**, enters the friend's exact **@id**, then clicks **message**. No keys to paste. Only one person should send the request.
6. On first contact, compare the safety code shown on both screens over a trusted channel. If it matches, the recipient clicks **accept chat**. Then type a message and press Enter. Declining a request creates no conversation.

**Accounts are local to this browser and address.** The website, a downloaded file and the Rust app can have separate storage. Another device or browser will need a new account and pairing. Clearing site data, private browsing and browser storage limits can remove records. Use **sign out** before sharing your device.

### If a call ends at “connecting”

1. Both of you refresh [Low](https://antiquay.github.io/low-messeger/) with **Ctrl+Shift+R**. Check for **v0.6** or newer. Keep the same browser and leave its site data intact.
2. Open your friend's chat and connect using **message**, **reconnect** or a private relay code.
3. Beside **/voice** and **/video**, choose **Calls · Relay**. One person starts a call and the other clicks **accept**. Allow microphone access and camera access for video. If **enable audio** appears, click it.
4. Wait for **connected · relay**. Both tabs must stay open. Try **/share** to show a window. **end** stops the call and leaves the chat open.

The default **Calls · Auto** tries WebRTC first. If it fails or stays at connecting for eight seconds after negotiation, compatible clients switch to the encrypted HTTPS relay. **Calls · Relay** skips WebRTC entirely and needs no TURN account. Expect extra delay and fewer video frames. If either person selects **WebRTC only** or enables **Use TURN only**, the HTTPS fallback is off. Call routing preferences last for the current tab.

### Your chats and username

The chat list shows pictures, nicknames, @ids, previews, dates and unread counts, with recent conversations first. Enter a saved nickname or @id to filter it. On small screens, use **← chats** to return to the list. You can browse other saved messages during a conversation. Low supports one live conversation at a time.

- To message a saved friend, open the chat and click **message**. If requests are off, both people can click **reconnect** within four minutes. Both people must be online for new messages. Previously saved messages are available locally.
- Requests are optional. Low remembers your preference in your local account and listens while you are on the Internet chat list or reading saved messages. It pauses during a live session. You can switch requests off or sign out at any time. Use one tab per account.
- IDs use 3–24 letters a–z, digits or underscores and are case-insensitive. They are unique among local accounts in this browser. **Anyone on another device can choose the same name.** There is no central account directory. Compare first-contact codes before trusting a name. For a saved friend, Low checks their existing private pairing. A new pairing with the same name stays separate.
- If an @id is unavailable, confirm the spelling and that your friend has requests on. You can also use a private code or direct invite.

### Request privacy

Username requests use the same public HTTPS relay as Relay chat. Low uses a hash of the recipient's @id for a temporary meeting address. Anyone who can guess the name can calculate that address and may infer when you are online. The relay can associate requests to the same address.

The initial request contains a random identifier and a fresh public key. The browsers use [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey) with P-256 ECDH, HKDF-SHA-256 and AES-GCM to protect the introduction and relay invitation. The answering browser learns the caller's @id before acceptance. Nicknames, photos and chat content follow acceptance. The safety code lets you check the exchange with your friend. Without that check, an impostor could answer a new name request. Never send a password to a contact.

### First connection using one private code

1. Both of you choose **relay chat**. You can also start here without making an invite first.
2. One person chooses **create relay code** and then **copy code**. Send the entire code privately to your friend. **It contains the encryption key.** Anyone with it could join or impersonate a friend.
3. Within four minutes, the other person pastes the code into the box under **Already have your friend’s code?** and selects **join with code**. There is no reply to send back.
4. When **connected** appears, type a message or use **+ media**. If the code expires, both people should start over with a fresh code.

Relay chat and **reconnect** send encrypted messages, photos, videos and call setup through the public [Piping Server](https://github.com/nwtgck/piping-server) at `ppng.io` over HTTPS. Both networks need access to that service. It can be unavailable or blocked. The service can see IP addresses, random room IDs, timing and transfer sizes. A saved pair reuses one random rendezvous ID when reconnecting. The host sends a fresh encrypted invitation for each session. No password, @id or encryption key goes into a relay URL. Relay calls use separate paths for live media. A failed media transfer can retry twice within 30 seconds. Chat remains available while its own connection works.

### Manage your profile and saved chats

- Click your profile or **settings** to change your nickname, picture or saved login preference. Choose a PNG, JPEG or WebP up to 8 MiB. Low crops it to a 96 × 96 JPEG. Your account @id stays the same.
- Turn off **Save new messages, photos and videos here** to keep future messages out of local history. Your profile, paired friends and existing history remain. If browser storage is unavailable, you can continue as a temporary guest.
- **Disconnect** returns to the list. Open a chat for **older** and **newer** messages. **Clear messages** keeps the saved pairing. **Forget friend** removes the pairing and its history on this device. Both people must pair again if either forgets the other.
- From the home screen use **settings → delete local account** to remove your account, local contacts and chats. This does not erase the other person's copy. Messages from Low 0.3 were temporary and cannot be recovered.

### About the portable file

To keep a standalone copy, [download the ZIP](https://github.com/Antiquay/low-messeger/archive/refs/heads/main.zip), extract it and open **Low.html** in a recent browser. On Linux press **Ctrl+O** in the browser and choose the file. Use the same browser and file when returning. Local file storage depends on browser policy.

The Rust app can regenerate this file with `cargo run --release -- export Low.html` in a location where the output does not already exist. You can also use **save Low for a friend** in the running Internet UI. If browser policy restricts local files, use the Rust app below. The Rust executable is required for LAN and optional Low TCP relay modes.

## Run the Rust app

Install stable Rust with Cargo and a desktop browser with WebRTC and Web Crypto. For a Windows MSVC build, install the Visual Studio C++ build tools and Windows SDK. On Linux, install a C linker. Low has no external Cargo or JavaScript dependencies.

Extract the source ZIP. Open a terminal in the folder containing `Cargo.toml` and run

```sh
cargo run --release
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787) on **your own** computer. Each person uses their own local address. Create a local account or sign in, then keep the terminal and browser tab open.

You can also build once with `cargo build --release --offline`. The app and its UI are embedded in a single executable. Launch `./target/release/low` on Linux or `.\target\release\low.exe` in Windows PowerShell. Use `--help` to see the modes. Set `LOW_UI` to choose a different loopback port if 8787 is occupied.

## Connect directly over the Internet

1. **Host** selects **create invite** and sends the encrypted invite to the friend as text or as `invite.low`. Use the file option if an app cuts off long text.
2. **Host** shares the separate 64-digit private key through a trusted, authenticated private channel. Never publish that key. Avoid sending a screenshot of the whole setup screen.
3. **Friend** selects **join with invite**, enters the key and pastes the invite or opens its file. Select **create reply** and send back the reply text or `reply.low` right away.
4. **Host** pastes the reply or opens its file and selects **connect**. Both tabs should show **connected**. Exchange a test message.

No shared Wi-Fi or manual port forwarding is required to exchange invitations. Invite mode needs a working direct WebRTC route or a TURN service. Reloading or disconnecting ends the Internet session. A saved friend can reconnect via HTTPS. For another direct session use a fresh invite. Keep the invitation and reply private and delete downloaded copies when done.

### If the connection fails

- **Cannot decrypt** — check the complete key and both text blocks. Only the matching host tab can apply a reply. Try the file buttons.
- **No direct route** — go to **settings → WebRTC routing** before pairing. The default [Cloudflare public STUN service](https://developers.cloudflare.com/realtime/sfu/get-started/connection-patterns/) helps discover an address. Replace or clear that address if needed. STUN cannot relay traffic.
- **Restricted Wi-Fi, mobile data or carrier NAT** — use an [authenticated TURN service](https://webrtc.org/getting-started/turn-server). Enter the TURN URLs your provider gives you, one per line, plus its temporary username and credential. For example, a provider may offer `turns:turn.example.org:5349?transport=tcp`. This example is a placeholder. Use the actual provider URL and credentials, never the provider’s administrative secret. Configure both endpoints and start a fresh invite. Low includes no hosted TURN account.
- **Want to avoid direct IP sharing** — both people should enable **Use TURN only** before pairing. Low then skips the configured STUN discovery service and requires relay candidates. If no relay candidate is available, setup stops.
- **No TURN and no direct path** — both people can use an @id chat or **relay chat** and choose **Calls · Relay** for calls. A self-hosted Low TCP relay is also available for chat and call setup.

### Chat and calls

Send text with Enter or choose **+ media** for PNG, JPEG, GIF, WebP, MP4, WebM or Ogg video up to 32 MiB. Playback depends on each browser’s codecs. A local sent message means the app queued or wrote the data. There are no read receipts or offline delivery.

Select **/voice** or **/video**. The caller grants device permission and the friend explicitly accepts or declines. Select **/share** during a call to replace outgoing video with a chosen window or screen. Microphone audio continues. System audio is excluded. Stop sharing to return to camera video or voice only. On Wayland, use a working PipeWire and desktop screen capture portal. In Settings, choose mint, amber, ice or paper.

HTTPS calls require Web Audio on both devices. Low captures mono audio at 16 kHz and up to two scaled JPEG frames per 360 ms packet. Screen sharing uses a higher resolution than camera video. The browser encrypts each packet with AES-GCM, binding it to the session, call, direction, retry number and sequence. Live call data stays out of saved messages. Direct invite, LAN and Low TCP sessions continue to use WebRTC for calls.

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

- GitHub Pages serves a static client. GitHub receives ordinary web requests for that page. Local passwords and stored history are never uploaded to GitHub. Hosted code can change with releases. Use a reviewed standalone copy if you want to pin the client version.
- **Remember me** stores a non-extractable [Web Crypto key in IndexedDB](https://www.w3.org/TR/WebCryptoAPI/#concepts) so the browser can unlock your local account. It does not store your password. Anyone with access to that browser profile, including code running on the same origin, can use a remembered login. Leave this option off on a shared device.
- The browser stores encrypted account, friend and message records in IndexedDB. A fresh 16-byte salt and PBKDF2-HMAC-SHA-256 with 600,000 iterations derive an AES-256-GCM key from the local password using [Web Crypto](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/deriveKey). Each record uses a random IV and authenticated record label. A hash of the account handle, record counts, sizes and ordering remain visible in browser storage. The theme is stored separately. Use a strong, unique password.
- The Internet invite and reply are authenticated and encrypted with AES-256-GCM in the browsers. They contain WebRTC connection descriptions including candidate addresses. Share the private key separately. Reconnection credentials are exchanged inside the paired session. Anyone with access to an unlocked account can use its saved pairings.
- Messages, files and call setup are encrypted in the browser in all modes. WebRTC also encrypts its [data channels](https://developer.mozilla.org/en-US/docs/Web/API/WebRTC_API/Using_data_channels) and live streams. The optional Low relay forwards traffic in memory without receiving the content key. It has no chat database.
- Direct connections can expose your IP to the other person. STUN sees the connecting IP. TURN and other relay operators can observe traffic timing, addresses and sizes. **Calls · Auto** may already have exchanged network addresses before switching to HTTPS. For an @id or relay chat where you want to avoid direct IP sharing, both people should choose **Calls · Relay** before starting the call. For a WebRTC session use **Use TURN only** on both devices. No third-party analytics, scripts or fonts are loaded.
- The live chat shows up to 100 entries or 128 MiB at a time. Saved history loads in pages of up to 50 entries or about 64 MiB. History size depends on [browser storage quotas](https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria). Close the app after the saving indicator finishes. LAN and TCP relay clients also retain up to 500 encrypted events or roughly 128 MiB in Rust process memory. **Lock** signs out in these modes. Stop the process with Ctrl+C to discard its temporary buffer. This buffer can replay messages even after browser history has been cleared.
- Someone with the key can read captured application ciphertext. The replay check is bounded and scoped to the current tab. Clipboard history, downloaded files, terminal scrollback, browser extensions, operating system records and recipient recordings are outside Low’s control. This project has not received an independent security audit.

## Verification

Run the Rust checks in the source folder.

```sh
cargo fmt --check
cargo test --locked --offline
cargo clippy --all-targets --offline -- -D warnings
```

Additional integration checks are separate from the app build.

- **JavaScript** — with Node 20 or newer, run `node tests/run.mjs` for crypto, framing, simulated browser storage and two-tab flows. It checks account isolation, remembered sign-in, username discovery and consent, same-name handling, search, unread counts, encrypted history, media and calls.
- **TCP** — run `cargo build --offline` then `python3 tests/loopback.py` (Windows `py tests/loopback.py`). The script chooses temporary local ports and checks the Internet UI, LAN and two outbound clients using a relay.
- **Browser** — open `tests/browser.html` in a recent browser and press **Run checks**. If your browser restricts local files, serve the source directory temporarily on loopback with `python3 -m http.server 8800 --bind 127.0.0.1` and use [the local test page](http://127.0.0.1:8800/tests/browser.html). The test checks Web Audio and canvas video over an in-memory relay, negotiates WebRTC locally and checks a file transfer without accessing a microphone or camera.
- **Live HTTPS relay** — **Test ppng.io** checks pairing and transfers. **Test relay calls over ppng.io** checks real HTTP transfers of encrypted synthetic call media on the current network. Both tests are optional. The service sees your IP address, timing and transfer sizes.
- **Two networks** — pair using separate connections, for example home Wi-Fi and an allowed mobile hotspot. Check chat in both directions, a photo, a video, call decline, voice, video, screen sharing and chat after hangup. Repeat with authenticated TURN and relay-only enabled on both computers. Also try Relay chat with a fresh code.
