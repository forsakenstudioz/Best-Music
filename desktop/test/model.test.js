import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, sortKey, compareNames, search, formatTime, formatLong, sorted, SONG_SORTS } from '../src/shared/model.js';

const raw = [
  { id: '1', path: 'C:/m/a.mp3', title: 'Track 10', artist: ['The Band'], album: 'First', track: 10, year: 2001, duration: 200000 },
  { id: '2', path: 'C:/m/b.mp3', title: 'Track 9', artist: ['The Band'], album: 'First', track: 9, year: 2001, duration: 100000 },
  { id: '3', path: 'C:/m/c.flac', title: '', artist: ['Ana & Ben'], album: '', genre: ['Pop; Rock'], duration: 60000 },
  { id: '4', path: 'C:/m/d.mp3', title: 'Café', artist: ['Ana'], albumArtist: ['Various'], album: 'Mix', duration: 30000 },
];

test('sort keys ignore leading articles and symbols, numbers sort naturally', () => {
  assert.equal(sortKey('The Beatles'), 'Beatles');
  assert.equal(sortKey('  (A Day)'), 'Day)');
  assert.ok(compareNames('Track 9', 'Track 10') < 0);
  assert.ok(compareNames('the beatles', 'Abba') > 0);
});

test('songs group into albums, artists and genres', () => {
  const lib = buildLibrary(raw, { separators: ['&', ';'] });
  assert.equal(lib.songs.length, 4);
  const first = lib.albums.find((a) => a.title === 'First');
  assert.deepEqual(first.songIds, ['2', '1'], 'album songs ordered by track number');
  assert.equal(first.year, 2001);
  assert.equal(first.duration, 300000);

  const untitled = lib.songById.get('3');
  assert.equal(untitled.title, 'c', 'falls back to the file name');
  assert.equal(untitled.album, 'Unknown album');
  assert.deepEqual(untitled.artists, ['Ana', 'Ben']);
  assert.deepEqual(untitled.genres, ['Pop', 'Rock']);

  // "Ana" from two songs is one artist; album artist "Various" owns the Mix album.
  const ana = lib.artists.filter((a) => a.name === 'Ana');
  assert.equal(ana.length, 1);
  assert.equal(ana[0].songs.length, 2);
  assert.ok(ana[0].appearsOn.some((al) => al.title === 'Mix'));
  assert.ok(lib.artists.find((a) => a.name === 'Various').albums.some((al) => al.title === 'Mix'));
  assert.equal(lib.songById.get('1').genres[0], 'Unknown genre');
});

test('ids are stable between builds', () => {
  const a = buildLibrary(raw);
  const b = buildLibrary([...raw].reverse());
  assert.deepEqual(a.albums.map((x) => x.id).sort(), b.albums.map((x) => x.id).sort());
  assert.deepEqual(a.artists.map((x) => x.id).sort(), b.artists.map((x) => x.id).sort());
});

test('search matches every word, ignoring case and accents', () => {
  const lib = buildLibrary(raw);
  assert.equal(search(lib, '  '), null);
  assert.deepEqual(search(lib, 'cafe').songs.map((s) => s.id), ['4']);
  assert.deepEqual(search(lib, 'band 10').songs.map((s) => s.id), ['1']);
  assert.equal(search(lib, 'first').albums.length, 1);
});

test('sorting and time formats', () => {
  const lib = buildLibrary(raw);
  assert.deepEqual(sorted(lib.songs, SONG_SORTS, 'duration', true).map((s) => s.id), ['1', '2', '3', '4']);
  assert.deepEqual(sorted(lib.songs, SONG_SORTS, 'nope').map((s) => s.title), ['c', 'Café', 'Track 9', 'Track 10']);
  assert.equal(formatTime(65000), '1:05');
  assert.equal(formatTime(3725000), '1:02:05');
  assert.equal(formatTime(NaN), '0:00');
  assert.equal(formatLong(125 * 60000), '2 h 5 min');
  assert.equal(formatLong(60 * 60000), '1 h');
});
