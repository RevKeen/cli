"use strict";

// Tests for the npm installer's transport and checksum checks (REV-13174).
// https.get is stubbed, so nothing here touches the network.

const test = require("node:test");
const assert = require("node:assert/strict");
const https = require("https");
const { EventEmitter } = require("events");

const { downloadFile, verifyDigest } = require("./install.js");

// Replace https.get for one test. Each entry in `responses` answers one call, in
// order; the stub records every URL it was asked to fetch.
function stubHttps(t, responses) {
  const calls = [];
  const original = https.get;
  https.get = (url, _options, onResponse) => {
    calls.push(String(url));
    const spec = responses.shift();
    const req = new EventEmitter();
    if (!spec) {
      process.nextTick(() => req.emit("error", new Error(`unexpected request to ${url}`)));
      return req;
    }
    const res = new EventEmitter();
    res.statusCode = spec.status;
    res.headers = spec.location ? { location: spec.location } : {};
    res.resume = () => {};
    process.nextTick(() => {
      onResponse(res);
      if (spec.body) {
        res.emit("data", Buffer.from(spec.body));
        res.emit("end");
      }
    });
    return req;
  };
  t.after(() => {
    https.get = original;
  });
  return calls;
}

test("refuses a plain-HTTP download URL before any request is made", async (t) => {
  const calls = stubHttps(t, []);
  await assert.rejects(
    downloadFile("http://github.com/revkeen/cli/releases/download/v0.3.1/x.tar.gz"),
    /Refusing a non-HTTPS URL/
  );
  assert.deepEqual(calls, []);
});

test("refuses a redirect that downgrades to plain HTTP, and does not follow it", async (t) => {
  const calls = stubHttps(t, [
    { status: 302, location: "http://objects.example.test/revkeen.tar.gz" },
  ]);
  await assert.rejects(
    downloadFile("https://github.com/revkeen/cli/releases/download/v0.3.1/x.tar.gz"),
    /Refusing a non-HTTPS URL: http:\/\/objects\.example\.test/
  );
  assert.equal(calls.length, 1, "the HTTP target must never be requested");
});

test("follows a protocol-relative redirect, resolved against the HTTPS origin", async (t) => {
  const calls = stubHttps(t, [
    { status: 301, location: "//objects.example.test/revkeen.tar.gz" },
    { status: 200, body: "archive" },
  ]);
  const buf = await downloadFile("https://github.com/revkeen/cli/releases/download/v0.3.1/x.tar.gz");
  assert.equal(buf.toString(), "archive");
  assert.equal(calls[1], "https://objects.example.test/revkeen.tar.gz");
});

test("follows an HTTPS redirect", async (t) => {
  const calls = stubHttps(t, [
    { status: 302, location: "https://objects.example.test/revkeen.tar.gz" },
    { status: 200, body: "archive" },
  ]);
  const buf = await downloadFile("https://github.com/revkeen/cli/releases/download/v0.3.1/x.tar.gz");
  assert.equal(buf.toString(), "archive");
  assert.equal(calls.length, 2);
});

test("a checksum mismatch is fatal", () => {
  const manifest = { archives: { "a.tar.gz": "0".repeat(64) } };
  assert.throws(() => verifyDigest(Buffer.from("tampered"), manifest, "a.tar.gz"), /Checksum mismatch/);
});

test("a matching checksum passes", () => {
  const crypto = require("crypto");
  const body = Buffer.from("archive");
  const digest = crypto.createHash("sha256").update(body).digest("hex");
  verifyDigest(body, { archives: { "a.tar.gz": digest } }, "a.tar.gz");
});
