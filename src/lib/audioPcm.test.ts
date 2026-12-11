import test from "node:test";
import assert from "node:assert/strict";
import {
  computeRms,
  encodeMicFrameToBase64,
  float32ToInt16Pcm,
  int16ToBase64,
  resampleFloat32,
} from "./audioPcm";

test("resampleFloat32 preserves length when already 16kHz", () => {
  const src = new Float32Array([0.1, -0.2, 0.3, -0.4]);
  const out = resampleFloat32(src, 16000, 16000);
  assert.equal(out.length, 4);
  assert.ok(Math.abs(out[2] - 0.3) < 1e-6);
  assert.notEqual(out, src);
});

test("resampleFloat32 averages buckets cleanly from 48kHz to 16kHz", () => {
  const src = new Float32Array([0.3, 0.3, 0.3, -0.6, -0.6, -0.6]);
  const out = resampleFloat32(src, 48000, 16000);
  assert.equal(out.length, 2);
  assert.ok(Math.abs(out[0] - 0.3) < 1e-5);
  assert.ok(Math.abs(out[1] + 0.6) < 1e-5);
});

test("float32ToInt16Pcm clamps extremes and maps zero cleanly", () => {
  const out = float32ToInt16Pcm(new Float32Array([-1.5, -1, 0, 1, 1.8]));
  assert.deepEqual(Array.from(out), [-32768, -32768, 0, 32767, 32767]);
});

test("int16ToBase64 encodes little-endian byte order", () => {
  const encoded = int16ToBase64(new Int16Array([0x0102, -1]));
  const bytes = Array.from(Buffer.from(encoded, "base64"));
  assert.deepEqual(bytes, [0x02, 0x01, 0xff, 0xff]);
});

test("computeRms returns 0 for silence and expected level for constant amplitude", () => {
  assert.equal(computeRms(new Float32Array(0)), 0);
  assert.equal(computeRms(new Float32Array([0, 0, 0, 0])), 0);
  assert.ok(Math.abs(computeRms(new Float32Array([0.25, -0.25, 0.25, -0.25])) - 0.25) < 1e-6);
});

test("encodeMicFrameToBase64 returns non-empty base64 at target byte size", () => {
  const frame48k = new Float32Array(480); // 10ms at 48kHz -> 160 samples -> 320 bytes
  const b64 = encodeMicFrameToBase64(frame48k, 48000);
  assert.equal(Buffer.from(b64, "base64").byteLength, 320);
});
