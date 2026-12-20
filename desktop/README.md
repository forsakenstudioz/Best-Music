# Iniya Isai for Windows and Linux

The desktop version of Iniya Isai: an offline music player with Smart shuffle, visualizers and
Rooms (listen together with phones and computers, on the same Wi-Fi or over the internet).

## Run from source

```
npm install
npm start
```

## Test

```
npm test
```

For testing the UI, `IISAI_DATA` sets a separate data folder and `IISAI_SCRIPT` runs a JSON list
of steps against the page (`{ "wait": ms }`, `{ "js": "code" }`, `{ "shot": "file.png" }`).

## Build

```
npm run dist:win     # installer and portable exe in dist/
npm run dist:linux   # AppImage and .deb in dist/
```
