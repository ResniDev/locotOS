import { arch, cpus, platform, release } from "node:os";
import { performance } from "node:perf_hooks";
import { detectTables, prepareTableDetector, type Zone } from "../shared/table-vision.js";

const width = 320;
const height = 180;
const columns = 4;
const rows = 3;
const zones: Zone[] = Array.from({ length: columns * rows }, (_, i) => ({
  id: `table-${i + 1}`,
  x: (i % columns + 0.125) / columns,
  y: (Math.floor(i / columns) + 0.125) / rows,
  width: 0.75 / columns,
  height: 0.75 / rows,
}));

const reference = new Uint8ClampedArray(width * height * 4);
for (let y = 0; y < height; y++) {
  for (let x = 0; x < width; x++) {
    const shade = 92 + (Math.floor(x / 8) * 17 + Math.floor(y / 5) * 13) % 65;
    reference.set([shade, shade + 9, shade - 7, 255], (y * width + x) * 4);
  }
}

// Prebuild the frames so timings measure detection after pixel capture.
const frames = Array.from({ length: 6 }, (_, index) => {
  const frame = reference.map((value, channel) => channel % 4 === 3 ? value : value + index * 4);
  for (const zone of zones.filter((_, i) => (i + index) % 3 === 0)) {
    const left = Math.round(zone.x * width);
    const top = Math.round(zone.y * height);
    for (let y = top + 4; y < top + 30; y++) {
      for (let x = left + 4; x < left + 37; x++) frame.set([40, 155, 185, 255], (y * width + x) * 4);
    }
  }
  return frame;
});

const streaming = prepareTableDetector(reference, width, height, zones);
const oneShot = (frame: Uint8ClampedArray) => detectTables(reference, frame, width, height, zones);
for (const [index, frame] of frames.entries()) {
  const result = streaming(frame);
  const comparison = oneShot(frame);
  if (zones.some(({ id }, i) => result[id] !== comparison[id] ||
      result[id] !== ((i + index) % 3 === 0 ? "occupied" : "empty"))) {
    throw new Error(`Unexpected occupancy readings for benchmark frame ${index + 1}`);
  }
}

const warmup = 150;
const iterations = 1_000;
function measure(label: string, detect: typeof streaming) {
  for (let i = 0; i < warmup; i++) detect(frames[i % frames.length]);
  const timings: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    detect(frames[i % frames.length]);
    timings.push(performance.now() - start);
  }
  timings.sort((a, b) => a - b);
  const middle = Math.floor(timings.length / 2);
  const median = timings.length % 2 === 0 ? (timings[middle - 1] + timings[middle]) / 2 : timings[middle];
  const p95 = timings[Math.ceil(timings.length * 0.95) - 1];
  console.log(`${label} | Median ${median.toFixed(3)} ms | p95 ${p95.toFixed(3)} ms`);
}

console.log(`${width}x${height} RGBA, ${zones.length} zones, ${frames.length} synthetic frames`);
console.log(`${iterations} measured calls after ${warmup} warmup calls per mode`);
console.log(`${cpus()[0]?.model ?? "Unknown CPU"} | ${platform()} ${release()} ${arch()} | Node ${process.versions.node} (V8 ${process.versions.v8})`);
measure("Streaming, calibration reused", streaming);
measure("One-shot, calibration included", oneShot);
