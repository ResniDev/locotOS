export type Zone = { id: string; x: number; y: number; width: number; height: number };
type Occupancy = "empty" | "occupied" | "unknown";
type Bounds = { left: number; top: number; right: number; bottom: number };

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

function usablePixel(reference: Uint8ClampedArray, frame: Uint8ClampedArray, i: number): boolean {
  const before = reference[i] + reference[i + 1] + reference[i + 2];
  const after = frame[i] + frame[i + 1] + frame[i + 2];
  return reference[i + 3] >= 250 && frame[i + 3] >= 250 &&
    before >= 45 && before <= 720 && after >= 45 && after <= 720;
}

// Reference and frame are equally sized RGBA images from the same fixed camera view.
export function detectTables(
  reference: Uint8ClampedArray,
  frame: Uint8ClampedArray,
  width: number,
  height: number,
  zones: Zone[],
): Record<string, Occupancy> {
  const result = Object.fromEntries(zones.map(zone => [zone.id, "unknown" as Occupancy]));
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 4 || height < 4 ||
      reference.length !== width * height * 4 || frame.length !== reference.length) return result;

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
  const samples = anchored ? background : all;
  const histograms = Array.from({ length: 3 }, () => new Uint32Array(511));
  let usable = 0;
  for (const i of samples) {
    if (!usablePixel(reference, frame, i)) continue;
    usable++;
    for (let c = 0; c < 3; c++) histograms[c][frame[i + c] - reference[i + c] + 255]++;
  }
  if (usable < samples.length * 0.7) return result;

  const offsets = histograms.map(histogram => medianOffset(histogram, usable));
  if (offsets.some(offset => Math.abs(offset) > 55)) return result;
  const [red, green, blue] = offsets;
  const changed = (i: number) => Math.max(
    Math.abs(frame[i] - reference[i] - red),
    Math.abs(frame[i + 1] - reference[i + 1] - green),
    Math.abs(frame[i + 2] - reference[i + 2] - blue),
  ) > changeThreshold;

  // Widespread residual change on the background usually means the view is unreliable.
  if (anchored && background.filter(i => usablePixel(reference, frame, i) && changed(i)).length > usable * 0.3) {
    return result;
  }

  const zoneIds = new Set<string>();
  const duplicateIds = new Set<string>();
  for (const { id } of zones) {
    if (zoneIds.has(id)) duplicateIds.add(id);
    zoneIds.add(id);
  }
  for (const [index, zone] of zones.entries()) {
    const rect = bounds[index];
    if (!rect || duplicateIds.has(zone.id)) continue;
    const stepX = Math.ceil((rect.right - rect.left) / 55);
    const stepY = Math.ceil((rect.bottom - rect.top) / 55);
    let total = 0;
    let visible = 0;
    let exposed = 0;
    let foreground = 0;
    for (let y = rect.top; y < rect.bottom; y += stepY) {
      for (let x = rect.left; x < rect.right; x += stepX) {
        const i = (y * width + x) * 4;
        total++;
        if (reference[i + 3] < 250 || frame[i + 3] < 250) continue;
        visible++;
        if (usablePixel(reference, frame, i)) exposed++;
        if (changed(i)) foreground++;
      }
    }
    if (visible < total * 0.75 || exposed < visible * 0.6) continue;
    const fraction = foreground / visible;
    if (fraction >= 0.18) result[zone.id] = "occupied";
    if (fraction <= 0.06) result[zone.id] = "empty";
  }
  return result;
}
