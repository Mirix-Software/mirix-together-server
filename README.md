<h1 align="center">Mirix Together Server</h1>

<p align="center">
  A small self-hosted watch party server. It keeps video playback in sync for everyone in a room.
</p>

<p align="center">
  <a href="https://github.com/Mirix-Software/mirix-together"><strong>Browser extension</strong></a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-it-keeps-people-in-sync">How it works</a> ·
  <a href="#protocol">Protocol</a> ·
  <a href="#limits">Limits</a> ·
  <a href="README.ru.md">Русский</a> ·
  <a href="LICENSE">GPL-3.0</a>
</p>

Mirix Together Server is the open source backend of [Mirix Together](https://github.com/Mirix-Software/mirix-together), a Chrome and Firefox extension for watching anime, movies and series together at a distance. It runs on [Bun](https://bun.sh), talks WebSocket and needs no database, no Redis and no accounts. The video never passes through it. The server only knows what the room wants to see, which second it is at and whom it should wait for.

You do not need your own server to use the extension. The version from the stores connects to the public one at `kino.mirix.tv`. This repository is for people who want to host a private watch party server, see how the sync works or write their own client.

## Features

- **Rooms by a short code.** Six characters without look-alikes, up to ten people, no sign-up.
- **One state for everyone.** Movie, episode, dub, player, play or pause, position and speed.
- **Fair order.** Actions are ordered by the moment of the press, not by the moment they arrive, so the last press wins even on a bad connection.
- **Patience with limits.** The room waits for a friend who is loading or watching an ad, and stops waiting when the time is up.
- **Seats survive a lost connection.** A page reload or a dropped network brings you back to the same seat in the same room.
- **Rooms survive a restart.** The first browser to come back brings a copy of the room, and the code stays the same.
- **Protection from abuse.** Limits on messages, connections, new rooms and guesses of the code.
- **Nothing on disk.** Rooms, names and addresses live in memory only and are never logged.

## Quick start

With Docker:

```bash
git clone https://github.com/Mirix-Software/mirix-together-server.git
cd mirix-together-server
docker compose up -d --build
curl http://127.0.0.1:8080/health   # ok
```

With Bun 1.5:

```bash
PORT=8080 HOST=127.0.0.1 bun run src/server/main.ts
```

There is nothing to install for the second option, the server has no runtime dependencies.

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `8080` | port to listen on |
| `HOST` | `127.0.0.1` | address to listen on, `0.0.0.0` inside a container |

### Behind nginx

The extension should reach your server over TLS, so put a proxy in front of it.

```nginx
map $http_upgrade $connection_upgrade {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name sync.example.com;
    # ssl_certificate and ssl_certificate_key go here

    location = /ws/v3 {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $connection_upgrade;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_read_timeout 3600s;
        proxy_send_timeout 3600s;
    }
}
```

Keep the `X-Real-IP` line. Limits per address are counted by it, and the server trusts the header only when the connection comes from a private network.

### Connect the extension

In the [extension repository](https://github.com/Mirix-Software/mirix-together) set `SERVER` in `src/background/config.ts` to `wss://sync.example.com/ws/v3` and run `bun run build`. Everyone in the room has to use the same build.

## How it keeps people in sync

1. **The room stores wishes, not players.** Only a person can change what the room plays. A player that hangs, lags or shows an ad changes nothing for the others.
2. **The server keeps the time.** Every player follows the position of the room by the server clock and not the player of a friend, so an error of one person does not spread.
3. **The press works at once.** What each action does is described by one pure function, `applyDeed` in [src/shared/room.ts](src/shared/room.ts). The same function runs on the server and in the extension, so the person who pressed sees the result before the server answers.
4. **Waiting is not a pause.** While a friend watches an ad the position stands still, but the room still wants to play. When the ad ends, everybody goes on without pressing anything.

| The room waits for | At most |
| --- | --- |
| a new episode, dub or player to load | 12 seconds |
| the rest after the first person is ready | 7 seconds, 1.5 if somebody pressed play |
| an ad | 3 minutes |

## Protocol

One WebSocket at `/ws/v3`, one JSON message in one text frame. Time is in milliseconds by the server clock, positions are in seconds. Every field is described in [src/shared/protocol.ts](src/shared/protocol.ts).

The first message of a connection is always `hello`. The answer is `welcome` with the full state of the room, or `bye` with a reason.

```jsonc
// client
{ "t": "hello", "v": 1, "name": "Ann", "key": "a-random-secret-of-the-seat", "c": 1766500000000, "room": { "do": "create" } }
// server
{ "t": "welcome", "code": "QWE234", "me": "p1", "c": 1766500000000, "s": 1766500000012, "seen": 0, "room": { "rev": 1, "playing": false /* and the rest of the state */ } }
// client, a press on pause
{ "t": "act", "n": 1, "at": 1766500004200, "deed": { "do": "pause", "position": 84.2 } }
```

| From the client | Meaning |
| --- | --- |
| `hello` | create a room, join by code or return to the same seat |
| `act` | a press of a person: `play`, `pause`, `seek`, `speed`, `pick`, `watch`, or a fact from the site: `next`, `settle` |
| `status` | what the player is doing now |
| `ping` | clock sync and the delay shown to the others |
| `name` | a new name, only your own |
| `snow` | whether this client shows snowballs, `true` or `false` |
| `snowball` | throw a snowball at a person, the room and the video do not change |
| `kick`, `leave` | remove a person, leave the room |

| From the server | Meaning |
| --- | --- |
| `welcome` | your seat, the clock and the whole room |
| `room` | the whole room after every change, so a lost message cannot break it |
| `people` | what the players of the others are doing |
| `pong` | answer to `ping` |
| `snowball` | somebody hit you with a snowball |
| `bye` | why the server closes the connection: `no-room`, `full`, `kicked`, `replaced`, `busy`, `version`, `rude` |

A client may send `snow` and `snowball` only if `welcome` had `"snow": true`. Servers older than 3.0.1 close the connection on messages they do not know.

Web pages cannot connect. The server accepts the origins `chrome-extension://` and `moz-extension://` and clients that send no `Origin` at all.

## Limits

| What | Limit |
| --- | --- |
| people in a room | 10 |
| message | 8 KB, text only |
| messages from one connection | 20 per second with a burst of 60 |
| snowballs from one person | 1 in 1.5 seconds |
| connections from one address and in total | 100 and 50,000 |
| new rooms from one address | 20 per minute |
| wrong codes from one address | 10 per minute |
| rooms in total | 20,000 |
| an empty room lives | 6 hours, 10 minutes if nothing was opened in it |
| a seat without connection is kept | 1 hour, or until a full room needs it |

The numbers are in [src/server/rules.ts](src/server/rules.ts) and in `LIMITS` of [src/shared/protocol.ts](src/shared/protocol.ts). In the load test one process holds a thousand rooms of two people, and a pause reaches the second person in about 2 ms on a laptop, not counting the network.

## Add rooms to your own Bun server

`withRooms` takes the same options as `Bun.serve` and adds only the path of the rooms. Your routes and your WebSocket handlers stay yours.

```ts
import { withRooms } from './src/server/rooms'

Bun.serve(withRooms({ port: 8080, fetch, websocket }))
```

Set `backpressureLimit` and `closeOnBackpressureLimit: true` in your `websocket` options, as [src/server/listen.ts](src/server/listen.ts) does.

## Tests

```bash
bun install
bun run typecheck
bun run test          # real server, real WebSockets
bun run test:broken   # breaks every rule in a copy of the code and checks that a test notices
```

Comments in the code are in Russian.

## FAQ

**Does the video go through the server?** No. Everyone watches on the site they opened themselves. The server passes only the name, the page address, the episode, the position and the state of the player.

**Does it work without the extension?** Yes, any program can speak the protocol above. The extension is just the client we wrote.

**Do rooms of version 2 and version 3 see each other?** No. Version 3 has a new protocol, everyone in a room needs version 3.0.0 or newer.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
