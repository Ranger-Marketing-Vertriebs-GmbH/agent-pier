import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import http from "node:http";
import { applicationFixture, fixtureFetch } from "../helpers/application.js";
import { uploadRequest } from "../helpers/file-uploads.js";
import { signedInUser } from "../helpers/users.js";

const fixture = (name) =>
  fs.readFile(new URL(`../fixtures/media/${name}`, import.meta.url));
const download = (file, inline = true) =>
  `/api/files/download?path=${encodeURIComponent(file)}${inline ? "&inline=1" : ""}`;

test("the explorer previews audio and video as media without reading them", async (t) => {
  const f = await applicationFixture(t);
  const mp3 = path.join(f.home, "tone.mp3"),
    mp4 = path.join(f.home, "clip.mp4"),
    fake = path.join(f.home, "fake.mp4");
  await fs.writeFile(mp3, await fixture("tone.mp3"));
  await fs.writeFile(mp4, await fixture("clip.mp4"));
  await fs.writeFile(fake, "plain text named like a video");
  const preview = async (file) =>
    (await f.request(`/api/files/preview?path=${encodeURIComponent(file)}`)).json();
  assert.deepEqual(await preview(mp3), {
    path: mp3,
    type: "media",
    kind: "audio",
    mime: "audio/mpeg",
  });
  assert.deepEqual(await preview(mp4), {
    path: mp4,
    type: "media",
    kind: "video",
    mime: "video/mp4",
  });
  // Bytes that are no video stay what they are: here a text file.
  assert.equal((await preview(fake)).type, "text");
});

test("inline media is served by byte range with its type and the inline file headers", async (t) => {
  const f = await applicationFixture(t);
  const bytes = await fixture("clip.mp4"),
    file = path.join(f.home, "clip.mp4");
  await fs.writeFile(file, bytes);

  const whole = await f.request(download(file));
  assert.equal(whole.status, 200);
  assert.equal(whole.headers.get("content-type"), "video/mp4");
  assert.match(whole.headers.get("content-disposition"), /^inline; filename="clip.mp4"/);
  assert.equal(whole.headers.get("accept-ranges"), "bytes");
  assert.equal(whole.headers.get("x-content-type-options"), "nosniff");
  assert.equal(
    whole.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
  assert.equal(whole.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.equal(whole.headers.get("cache-control"), "no-store");
  assert.equal(whole.headers.get("content-length"), String(bytes.length));
  assert.deepEqual(Buffer.from(await whole.arrayBuffer()), bytes);

  for (const [range, start, end] of [
    ["bytes=100-199", 100, 199],
    ["bytes=1000-", 1000, bytes.length - 1],
    ["bytes=-50", bytes.length - 50, bytes.length - 1],
    [`bytes=10-${bytes.length + 500}`, 10, bytes.length - 1],
  ]) {
    const part = await f.request(download(file), { headers: { range } });
    assert.equal(part.status, 206, range);
    assert.equal(
      part.headers.get("content-range"),
      `bytes ${start}-${end}/${bytes.length}`,
    );
    assert.equal(part.headers.get("content-length"), String(end - start + 1));
    assert.equal(part.headers.get("content-type"), "video/mp4");
    assert.deepEqual(
      Buffer.from(await part.arrayBuffer()),
      bytes.subarray(start, end + 1),
    );
  }

  const past = await f.request(download(file), {
    headers: { range: `bytes=${bytes.length}-` },
  });
  assert.equal(past.status, 416);
  assert.equal(past.headers.get("content-range"), `bytes */${bytes.length}`);
  assert.equal((await past.arrayBuffer()).byteLength, 0);

  // Several ranges or a conditional range get the whole file, as RFC 9110 allows.
  for (const headers of [
    { range: "bytes=0-1,5-6" },
    { range: "bytes=0-1", "if-range": '"old"' },
  ]) {
    const full = await f.request(download(file), { headers });
    assert.equal(full.status, 200);
    assert.equal((await full.arrayBuffer()).byteLength, bytes.length);
  }
});

test("a range of a plain download stays an attachment, and fake media is never inline", async (t) => {
  const f = await applicationFixture(t);
  const bytes = await fixture("tone.mp3"),
    file = path.join(f.home, "tone.mp3"),
    fake = path.join(f.home, "page.mp3");
  await fs.writeFile(file, bytes);
  await fs.writeFile(fake, "<html><script>alert(1)</script></html>");
  const part = await f.request(download(file, false), {
    headers: { range: "bytes=0-9" },
  });
  assert.equal(part.status, 206);
  assert.equal(part.headers.get("content-type"), "application/octet-stream");
  assert.match(part.headers.get("content-disposition"), /^attachment;/);
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(0, 10));
  const inline = await f.request(download(file));
  assert.equal(inline.headers.get("content-type"), "audio/mpeg");
  const forged = await f.request(download(fake), { headers: { range: "bytes=0-4" } });
  assert.equal(forged.headers.get("content-type"), "application/octet-stream");
  assert.match(forged.headers.get("content-disposition"), /^attachment;/);
  assert.notEqual(
    forged.headers.get("content-security-policy"),
    "default-src 'none'; sandbox",
  );
});

test("range requests keep every access check of the download route", async (t) => {
  const f = await applicationFixture(t);
  const bytes = await fixture("tone.mp3");
  const project = path.join(f.home, "project");
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, "tone.mp3"), bytes);
  await fs.writeFile(path.join(f.home, "outside.mp3"), bytes);
  const range = { range: "bytes=0-9" };

  // No login, a foreign origin and a machine token are refused before any byte.
  for (const [headers, status] of [
    [{ cookie: "" }, 401],
    [{ origin: "https://invalid.example" }, 403],
    [{ authorization: "Bearer fake" }, 403],
  ]) {
    const refused = await fetch(`${f.url}${download(path.join(project, "tone.mp3"))}`, {
      headers: { cookie: f.cookie, origin: f.url, ...range, ...headers },
    });
    assert.equal(refused.status, status);
    assert.equal(refused.headers.get("content-range"), null);
  }

  // A restricted user has no file explorer, with or without a range: the owner's
  // routes do not exist for her.
  const { cookie } = await signedInUser(f);
  const user = await fetch(`${f.url}${download(path.join(project, "tone.mp3"))}`, {
    headers: { cookie, origin: f.url, ...range },
  });
  assert.equal(user.status, 404);
  assert.equal(user.headers.get("content-range"), null);

  // A session's explorer stays inside its project.
  await f.application.sessions.save({
    id: "media-project",
    name: "media-project",
    tool: "shell",
    status: "exited",
    cwd: project,
  });
  const base = "/api/sessions/media-project/files/explorer/download?inline=1&path=";
  const inside = await f.request(`${base}tone.mp3`, { headers: range });
  assert.equal(inside.status, 206);
  assert.equal(inside.headers.get("content-type"), "audio/mpeg");
  assert.deepEqual(Buffer.from(await inside.arrayBuffer()), bytes.subarray(0, 10));
  for (const outside of ["../outside.mp3", path.join(f.home, "outside.mp3")]) {
    const escaped = await f.request(`${base}${encodeURIComponent(outside)}`, {
      headers: range,
    });
    assert.equal(escaped.status, 403, outside);
    assert.equal(escaped.headers.get("content-range"), null);
  }
});

// A player that paused: it got the headers of its range and reads no further.
function pausedPlayer(f, file) {
  return new Promise((resolve, reject) => {
    const request = http.get(
      `${f.url}${download(file)}`,
      { headers: { cookie: f.cookie, origin: f.url, range: "bytes=0-" } },
      (response) => {
        response.pause();
        resolve({ status: response.status ?? response.statusCode, request });
      },
    );
    request.on("error", reject);
  });
}

test(
  "paused players hold no transfer slot: downloads and uploads go on",
  { timeout: 30000 },
  async (t) => {
    const f = await applicationFixture(t);
    const jobs = f.application.files.jobs;
    const movie = path.join(f.home, "long.mp4");
    await fs.writeFile(movie, await fixture("clip.mp4"));
    await fs.truncate(movie, 256 * 1024 * 1024);
    const players = [];
    t.after(() => players.forEach(({ request }) => request.destroy()));
    for (let i = 0; i < 4; i++) players.push(await pausedPlayer(f, movie));
    assert.deepEqual(
      players.map(({ status }) => status),
      [206, 206, 206, 206],
    );
    assert.equal(jobs.transfers, 0);

    const small = path.join(f.home, "small.txt");
    await fs.writeFile(small, "quick");
    const started = Date.now();
    const plain = await f.request(download(small, false));
    assert.equal(plain.status, 200);
    assert.equal(await plain.text(), "quick");

    const { scopeId } = await (await f.request("/api/files/context")).json();
    const created = await f.request("/api/files/uploads", {
      method: "POST",
      headers: { "X-File-Scope": scopeId },
      body: {
        scopeId,
        requestId: uploadRequest(),
        path: f.home,
        name: "up.bin",
        bytes: 3,
      },
    });
    assert.equal(created.status, 201, await created.clone().text());
    const { uploadId } = await created.json();
    const uploaded = await fixtureFetch(
      `${f.url}/api/files/uploads/${uploadId}/content`,
      {
        method: "PUT",
        headers: {
          origin: f.url,
          "X-File-Scope": scopeId,
          "content-type": "application/octet-stream",
        },
        body: "abc",
      },
    );
    assert.equal((await uploaded.json()).status, "completed");
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  },
);

test("a range of an empty file is not satisfiable", async (t) => {
  const f = await applicationFixture(t);
  const empty = path.join(f.home, "empty.mp3");
  await fs.writeFile(empty, "");
  for (const range of ["bytes=-5", "bytes=0-"]) {
    const answer = await f.request(download(empty), { headers: { range } });
    assert.equal(answer.status, 416, range);
    assert.equal(answer.headers.get("content-range"), "bytes */0");
  }
  assert.equal((await f.request(download(empty))).status, 200);
});
