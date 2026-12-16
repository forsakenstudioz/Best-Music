# Iniya Isai

**An offline music player for Android with Smart shuffle**, so the next song fits the last one, a bit like YouTube's suggestions, but entirely on your phone.

Iniya Isai is a fork of **[Auxio](https://github.com/OxygenCobalt/Auxio)** by Alexander Capehart (OxygenCobalt) and contributors. Almost all of Iniya Isai is their work: the library, the tag reading, the playback engine and the interface. Iniya Isai (Tamil for "sweet music") adds Smart shuffle and Rooms on top. Like Auxio, Iniya Isai is licensed under the **GNU GPL v3.0** (see [`LICENSE`](LICENSE)). Auxio's original README is kept in [`README.auxio.md`](README.auxio.md).

> Iniya Isai is not affiliated with or endorsed by the Auxio project. Please report Iniya Isai bugs here, not to Auxio.

## Download

Get **`IniyaIsai-v….apk`** from the **[latest release](https://github.com/forsakenstudioz/Best-Music/releases/latest)**. Open it on your phone and allow "Install unknown apps" when Android asks. Needs Android 7 or newer. Iniya Isai installs separately from Auxio, so you can keep both.

## Smart shuffle

Normal shuffle picks songs completely at random. Smart shuffle (Settings → Personalize → **Smart shuffle**, on by default) picks each next song by weighted chance, so the queue flows:

- **What you like:** songs you listen to most of the way through are favoured, and songs you skip early are played less. New songs start neutral.
- **What fits:** after a song, ones by the same artist, in the same genre, from the same album or from a similar year are more likely. So are songs you have happily listened to after this one before, while ones you skipped after it are less likely.
- **Variety:** songs heard in the last few hours are held back, and it avoids a third song in a row by the same artist or from the same album.
- **Adapts while you listen:** skipping a song re-plans the upcoming queue from the new song, and makes that artist less likely for the rest of the session.

It never picks strictly "the best" song, so shuffle stays fresh.

**What counts as what:** hearing 60% or more of a song (or to the end) is a play. Leaving before 35% is a skip. Going back to the previous song doesn't count either way.

**Privacy:** everything Smart shuffle learns stays in a small database on your phone (`smart_shuffle.db`). It is never sent anywhere.

**When it holds back:** if you edit the queue yourself (play next, add, move, remove), a skip won't reshuffle your edits. Very large libraries plan the next 150 songs carefully and the rest at random, so starting a shuffle stays instant.

Code: [`playback/smart/`](app/src/main/java/org/oxycblt/auxio/playback/smart), wired in through [`ExoPlaybackStateHolder.kt`](app/src/main/java/org/oxycblt/auxio/playback/service/ExoPlaybackStateHolder.kt).

### Planned

- Analysing how each song sounds (tempo, energy, loudness) for smoother transitions
- A button to reset what Smart shuffle has learned

## Rooms: listen together on the same Wi-Fi

Tap the **Rooms** button at the top of the home screen. One phone creates a room and gets a 4-digit PIN. Friends on the same Wi-Fi see it under "Rooms on this Wi-Fi" (or type its address) and join with the PIN.

- Everyone hears the same song at the same time. Each phone plays it and keeps itself in step with the host.
- Anyone can add songs from **their own** library. Other phones stream the song from that phone while it plays. Nothing is copied or saved.
- The host decides what each person may do: play/pause, skip, add songs, arrange the queue. New people can only add songs at first. The host can also remove people.
- The ♡ button saves a song's title and artist to **Saved songs**, so you can find it later. It doesn't download anything.
- The host's phone needs to stay on Wi-Fi. If the host leaves, the room ends.

On the same Wi-Fi, everything goes directly between the phones. There's no server and no account.

### Internet rooms

When creating a room, switch on **Let people join over the internet**. The room gets an invite code like `K7QM-2XRT-9PLC-WD4H`. Tap **Share invite** to send it in any chat app. Friends anywhere tap the `pulse://room/…` link, or go to Rooms → **Join with invite code**.

- The phones connect **directly to each other** (WebRTC). The music never goes through a server.
- To find each other, the phones exchange a few small messages through a free public MQTT broker (HiveMQ, EMQX or Mosquitto, whichever is up). Those messages are encrypted with the invite code (AES-GCM), so the broker only sees scrambled bytes. The code itself is never sent.
- The invite code is the key to the room: anyone who has it can join. Only share it with people you want in.
- Songs added by someone on the internet reach everyone else through the host's phone.
- There's no relay server. On some mobile networks two phones can't connect directly (roughly 1 in 5 cases). If joining fails, switching between Wi-Fi and mobile data usually helps.
- Internet rooms need an ARM phone (nearly all phones). The x86 build of WebRTC isn't included, to keep the app smaller.

Code: [`rooms/`](app/src/main/java/org/oxycblt/auxio/rooms).

## Building

Requires **JDK 21**, the Android SDK (platform 36), **NDK 28.2.13676358** and **CMake 3.22.1**. Auxio's tag reader is native C++ (TagLib), and the Media3 library is built from the `media` submodule.

```
git clone --recurse-submodules https://github.com/forsakenstudioz/Best-Music.git
cd Best-Music
./gradlew :app:assembleDebug        # Windows: gradlew.bat :app:assembleDebug
```

The debug APK installs as **Iniya Isai Debug** (`dev.bestmusic.pulse.debug`), next to the official Auxio if you have it.

## Credits

- [Auxio](https://github.com/OxygenCobalt/Auxio): the app Iniya Isai is built on, GPL-3.0
- [Media3 / ExoPlayer](https://github.com/androidx/media): playback, Apache-2.0
- [TagLib](https://taglib.org/): tag reading, LGPL-2.1 / MPL-1.1
