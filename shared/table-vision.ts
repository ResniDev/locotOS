export type Zone = { id: string; x: number; y: number; width: number; height: number };
type Occupancy = "empty" | "occupied" | "unknown";
type Bounds = { left: number; top: number; right: number; bottom: number };
type Sample = { index: number; red: number; green: number; blue: number; exposed: boolean };
type TableDetector = (frame: Uint8ClampedArray) => Record<string, Occupancy>;

const changeThreshold = 30;

function zoneBounds(zone: Zone, width: number, height: number): Bounds | undefined {
  const { x, y, width: w, height: h } = zone;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || y < 0 || w <= 0 || h <= 0 ||
      x + w > 1 + Number.EPSILON || y + h > 1 + Number.EPSILON) return;
  const left = Math.round(x * width);
  const top = Math.round(y * height);
  const right = Math.round((x + w) * width);
  const bottom = Math.round((y + h) * height);
  if (right - left < 4 || bottom - top < 4) return;
  return { left, top, right, bottom };
}

function medianOffset(histogram: Uint32Array, count: number): number {
  let seen = 0;
  for (let i = 0; i < histogram.length; i++) {
    seen += histogram[i];
    if (seen > count / 2) return i - 255;
  }
  return 0;
}

function exposed(pixels: Uint8ClampedArray, index: number): boolean {
  const sum = pixels[index] + pixels[index + 1] + pixels[index + 2];
  return sum >= 45 && sum <= 720;
}

function samplePixel(reference: Uint8ClampedArray, index: number, correctlyExposed: boolean): Sample {
  return {
    index,
    red: reference[index],
    green: reference[index + 1],
    blue: reference[index + 2],
    exposed: correctlyExposed,
  };
}

function unknownTables(zones: Zone[]): Record<string, Occupancy> {
  return Object.fromEntries(zones.map(zone => [zone.id, "unknown"]));
}

// Calibrate once for a fixed camera view, then classify equally sized RGBA frames.
export function prepareTableDetector(
  reference: Uint8ClampedArray,
  width: number,
  height: number,
  zones: Zone[],
): TableDetector {
  const unknown = unknownTables(zones);
  const expectedLength = reference.length;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 4 || height < 4 ||
      expectedLength !== width * height * 4) return () => ({ ...unknown });

  const bounds = zones.map(zone => zoneBounds(zone, width, height));
  const background: number[] = [];
  const all: number[] = [];
  const strideX = Math.ceil(width / 100);
  const strideY = Math.ceil(height / 100);
  for (let y = 0; y < height; y += strideY) {
    for (let x = 0; x < width; x += strideX) {
      const i = (y * width + x) * 4;
      all.push(i);
      if (!bounds.some(rect => rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom)) {
        background.push(i);
      }
    }
  }

  // Use pixels outside the zones to estimate color shifts when enough background is visible.
  const anchored = background.length >= Math.max(16, all.length / 8);
  const backgroundPositions = anchored ? background : all;
  const minimumBackground = backgroundPositions.length * 0.7;
  const backgroundSamples: Sample[] = [];
  for (const index of backgroundPositions) {
    if (reference[index + 3] >= 250 && exposed(reference, index)) {
      backgroundSamples.push(samplePixel(reference, index, true));
    }
  }
  if (backgroundSamples.length < minimumBackground) return () => ({ ...unknown });

  const zoneIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const { id } of zones) {
    if (zoneIds.has(id)) duplicateIds.add(id);
    zoneIds.add(id);
  }
  const tableSamples = zones.flatMap((zone, index) => {
    const rect = bounds[index];
    if (!rect || duplicateIds.has(zone.id)) return [];
    const stepX = Math.ceil((rect.right - rect.left) / 55);
    const stepY = Math.ceil((rect.bottom - rect.top) / 55);
    let total = 0;
    const samples: Sample[] = [];
    for (let y = rect.top; y < rect.bottom; y += stepY) {
      for (let x = rect.left; x < rect.right; x += stepX) {
        const i = (y * width + x) * 4;
        total++;
        if (reference[i + 3] >= 250) samples.push(samplePixel(reference, i, exposed(reference, i)));
      }
    }
    return [{ id: zone.id, minimumVisible: total * 0.75, samples }];
  });

  const red = new Uint32Array(511);
  const green = new Uint32Array(511);
  const blue = new Uint32Array(511);
  const usableBackground = new Array<Sample>(backgroundSamples.length);
  return frame => {
    const result = { ...unknown };
    if (frame.length !== expectedLength) return result;
    red.fill(0);
    green.fill(0);
    blue.fill(0);
    let usable = 0;
    for (const sample of backgroundSamples) {
      const i = sample.index;
      if (frame[i + 3] < 250 || !exposed(frame, i)) continue;
      usableBackground[usable++] = sample;
      red[frame[i] - sample.red + 255]++;
      green[frame[i + 1] - sample.green + 255]++;
      blue[frame[i + 2] - sample.blue + 255]++;
    }
    if (usable < minimumBackground) return result;
    const redOffset = medianOffset(red, usable);
    const greenOffset = medianOffset(green, usable);
    const blueOffset = medianOffset(blue, usable);
    if (Math.max(Math.abs(redOffset), Math.abs(greenOffset), Math.abs(blueOffset)) > 55) return result;

    const changed = (sample: Sample) => {
      const i = sample.index;
      return Math.max(
        Math.abs(frame[i] - sample.red - redOffset),
        Math.abs(frame[i + 1] - sample.green - greenOffset),
        Math.abs(frame[i + 2] - sample.blue - blueOffset),
      ) > changeThreshold;
    };
    if (anchored) {
      // Widespread residual change on the background usually means the view is unreliable.
      let residual = 0;
      for (let i = 0; i < usable; i++) {
        if (changed(usableBackground[i]) && ++residual > usable * 0.3) return result;
      }
    }
    for (const { id, minimumVisible, samples } of tableSamples) {
      let visible = 0;
      let correctlyExposed = 0;
      let foreground = 0;
      for (const sample of samples) {
        const i = sample.index;
        if (frame[i + 3] < 250) continue;
        visible++;
        if (sample.exposed && exposed(frame, i)) correctlyExposed++;
        if (changed(sample)) foreground++;
      }
      if (visible < minimumVisible || correctlyExposed < visible * 0.6) continue;
      const fraction = foreground / visible;
      if (fraction >= 0.18) result[id] = "occupied";
      if (fraction <= 0.06) result[id] = "empty";
    }
    return result;
  };
}

export function detectTables(
  reference: Uint8ClampedArray,
  frame: Uint8ClampedArray,
  width: number,
  height: number,
  zones: Zone[],
): Record<string, Occupancy> {
  if (frame.length !== reference.length) return unknownTables(zones);
  return prepareTableDetector(reference, width, height, zones)(frame);
}
