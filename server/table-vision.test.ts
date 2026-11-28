import { expect, test } from "vitest";
import { detectTables, prepareTableDetector, type Zone } from "../shared/table-vision.js";

const width = 100;
const height = 80;
const zones: Zone[] = [
  { id: "table-a", x: 0.1, y: 0.25, width: 0.3, height: 0.5 },
  { id: "table-b", x: 0.6, y: 0.25, width: 0.3, height: 0.5 },
];
type Channels = [number, number, number, number];

function pixels(color: (x: number, y: number) => Channels) {
  const image = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) image.set(color(x, y), (y * width + x) * 4);
  }
  return image;
}

function room(x: number, y: number): Channels {
  return (Math.floor(x / 5) + Math.floor(y / 5)) % 2 === 0
    ? [145, 115, 95, 255]
    : [95, 75, 65, 255];
}

const reference = pixels(room);

test("marks both table zones empty in the empty-room view", () => {
  expect(detectTables(reference, pixels(room), width, height, zones)).toEqual({
    "table-a": "empty", "table-b": "empty",
  });
});

test("detects a local change while compensating for a room-wide color shift", () => {
  const frame = pixels((x, y) => {
    if (x >= 14 && x < 30 && y >= 24 && y < 48) return [35, 150, 170, 255];
    const [r, g, b] = room(x, y);
    return [r + 20, g + 25, b + 11, 255];
  });
  expect(detectTables(reference, frame, width, height, zones)).toEqual({
    "table-a": "occupied", "table-b": "empty",
  });
});

test("keeps a marginal foreground change unknown", () => {
  const frame = pixels((x, y) => x >= 15 && x < 27 && y >= 25 && y < 37
    ? [20, 190, 80, 255] : room(x, y));
  expect(detectTables(reference, frame, width, height, zones)).toEqual({
    "table-a": "unknown", "table-b": "empty",
  });
});

test("keeps invalid zones unknown without suppressing valid zones", () => {
  const invalid = { ...zones[1], width: 0.8 };
  expect(detectTables(reference, reference, width, height, [zones[0], invalid])).toEqual({
    "table-a": "empty", "table-b": "unknown",
  });
});

const unknown = { "table-a": "unknown", "table-b": "unknown" };

test("rejects truncated data and fully transparent video frames", () => {
  expect(detectTables(reference, reference.slice(0, -4), width, height, zones)).toEqual(unknown);
  expect(detectTables(reference, new Uint8ClampedArray(reference.length), width, height, zones)).toEqual(unknown);
});

test("an opaque stuck-black feed never gives an empty reading", () => {
  const black = pixels(() => [0, 0, 0, 255]);
  expect(detectTables(reference, black, width, height, zones)).toEqual(unknown);
  expect(detectTables(reference, black, width, height, zones)).toEqual(unknown);
  expect(detectTables(black, black, width, height, zones)).toEqual(unknown);
});

test("a camera shift that changes much of the background leaves both zones unknown", () => {
  const stripes = [6, 4, 7, 6, 5, 8, 7, 5, 8, 5, 6, 4, 7, 5, 8, 6, 3];
  const wall = stripes.flatMap((size, stripe) => Array<number>(size).fill(stripe % 2 === 0 ? 70 : 155));
  const view = (offset: number) => pixels((x, y) => {
    const shade = wall[Math.min(x + offset, width - 1)] + Math.floor(y / 10);
    return [shade, shade, shade, 255];
  });
  expect(detectTables(view(0), view(5), width, height, zones)).toEqual(unknown);
});

test("the prepared detector reuses its calibration across valid and malformed frames", () => {
  const calibration = reference.slice();
  const tableZones = zones.map(zone => ({ ...zone }));
  const detect = prepareTableDetector(calibration, width, height, tableZones);
  const occupied = pixels((x, y) => x >= 14 && x < 30 && y >= 24 && y < 48
    ? [40, 150, 180, 255] : room(x, y));
  calibration.fill(0);
  tableZones[0].x = 0.5;
  tableZones[0].id = "renamed";
  for (const frame of [reference, occupied, new Uint8ClampedArray(0), occupied, reference]) {
    expect(detect(frame)).toEqual(detectTables(reference, frame, width, height, zones));
  }
});

test("a malformed calibration and duplicate IDs remain unknown", () => {
  expect(prepareTableDetector(reference, -1, height, zones)(reference)).toEqual(unknown);
  expect(prepareTableDetector(reference.slice(4), width, height, zones)(reference)).toEqual(unknown);
  const duplicates = [zones[0], { ...zones[1], id: zones[0].id }];
  expect(prepareTableDetector(reference, width, height, duplicates)(reference)).toEqual({
    "table-a": "unknown",
  });
});
