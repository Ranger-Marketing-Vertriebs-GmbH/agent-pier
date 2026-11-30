import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import {
  isMediaName,
  mediaContainer,
  mediaType,
} from "../../server/features/files/file-media.js";

const fixture = (name) =>
  fs.readFile(new URL(`../fixtures/media/${name}`, import.meta.url));
const ftyp = (brand, ...compatible) => {
  const brands = [brand, ...compatible];
  const box = Buffer.alloc(16 + 4 * compatible.length);
  box.writeUInt32BE(box.length, 0);
  box.write("ftyp", 4, "latin1");
  box.write(brand, 8, "latin1");
  brands.slice(1).forEach((value, index) => box.write(value, 16 + 4 * index, "latin1"));
  return box;
};
const riff = (form) =>
  Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from(form)]);
const ebml = (docType) =>
  Buffer.concat([
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x80 | (3 + docType.length)]),
    Buffer.from([0x42, 0x82, 0x80 | docType.length]),
    Buffer.from(docType),
  ]);

test("real MP3 and MP4 fixtures are audio and video", async () => {
  assert.deepEqual(mediaType("tone.mp3", await fixture("tone.mp3")), {
    kind: "audio",
    type: "audio/mpeg",
  });
  assert.deepEqual(mediaType("clip.mp4", await fixture("clip.mp4")), {
    kind: "video",
    type: "video/mp4",
  });
  assert.deepEqual(mediaType("Clip.MOV", await fixture("clip.mp4")), {
    kind: "video",
    type: "video/quicktime",
  });
});

test("every playable extension maps to its kind and type when its container matches", () => {
  const ogg = Buffer.from("OggS\0\x02\0\0\0\0\0\0", "latin1");
  const adts = Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0]);
  const id3 = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
  for (const [name, head, kind, type] of [
    ["a.mp3", id3, "audio", "audio/mpeg"],
    ["a.m4a", ftyp("M4A ", "isom"), "audio", "audio/mp4"],
    ["a.aac", adts, "audio", "audio/aac"],
    ["a.aac", ftyp("M4A "), "audio", "audio/mp4"],
    ["a.wav", riff("WAVE"), "audio", "audio/wav"],
    ["a.ogg", ogg, "audio", "audio/ogg"],
    ["a.oga", ogg, "audio", "audio/ogg"],
    ["a.opus", ogg, "audio", "audio/ogg"],
    ["a.flac", Buffer.from("fLaC\0\0\0\x22"), "audio", "audio/flac"],
    ["a.weba", ebml("webm"), "audio", "audio/webm"],
    ["v.mp4", ftyp("isom", "mp41"), "video", "video/mp4"],
    ["v.m4v", ftyp("M4V "), "video", "video/mp4"],
    ["v.mov", ftyp("qt  "), "video", "video/quicktime"],
    ["v.webm", ebml("webm"), "video", "video/webm"],
    ["v.ogv", ogg, "video", "video/ogg"],
    ["v.mkv", ebml("matroska"), "video", "video/x-matroska"],
    ["v.avi", riff("AVI "), "video", "video/x-msvideo"],
  ])
    assert.deepEqual(mediaType(name, head), { kind, type }, name);
});

test("a known extension over other bytes, and unknown extensions, are no media", async () => {
  const mp3 = await fixture("tone.mp3");
  assert.equal(mediaType("page.mp4", Buffer.from("<html><script>x</script>")), null);
  assert.equal(mediaType("clip.mp4", mp3), null);
  assert.equal(mediaType("song.mp3", riff("WAVE")), null);
  assert.equal(mediaType("movie.avi", riff("WAVE")), null);
  assert.equal(mediaType("still.mp4", ftyp("heic", "mif1")), null);
  assert.equal(mediaType("tone.bin", mp3), null);
  assert.equal(mediaType("tone", mp3), null);
  assert.equal(mediaType("empty.mp3", Buffer.alloc(0)), null);
  assert.equal(mediaContainer(Buffer.from("plain text")), null);
  assert.equal(mediaContainer("OggS"), null);
  assert.equal(isMediaName("/x/Song.FLAC"), true);
  assert.equal(isMediaName("/x/notes.txt"), false);
  assert.equal(isMediaName("/x/.mp3/file"), false);
});
