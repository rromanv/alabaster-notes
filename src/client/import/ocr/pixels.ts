// Yield between bands in both passes so the fallback can service cancellation.
export function* normalizeBands(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): Generator<void> {
  const count = width * height
  if (count <= 0 || data.length < count * 4) return
  const gray = new Uint8Array(count)
  const radius = Math.max(24, Math.min(96, Math.round(Math.min(width, height) / 12)))
  const stride = width + 1
  const length = stride * (height + 1)
  const sums = count * 255 <= 0xffff_ffff ? new Uint32Array(length) : new Float64Array(length)
  for (let y = 0; y < height; y++) {
    let rowSum = 0
    for (let x = 0; x < width; x++) {
      const index = y * width + x
      const offset = index * 4
      const value = Math.round(
        0.299 * (data[offset] ?? 0) +
          0.587 * (data[offset + 1] ?? 0) +
          0.114 * (data[offset + 2] ?? 0),
      )
      gray[index] = value
      rowSum += value
      sums[(y + 1) * stride + x + 1] = (sums[y * stride + x + 1] ?? 0) + rowSum
    }
    if (y % 32 === 31) yield
  }
  for (let y = 0; y < height; y++) {
    const top = Math.max(0, y - radius)
    const bottom = Math.min(height, y + radius + 1)
    for (let x = 0; x < width; x++) {
      const left = Math.max(0, x - radius)
      const right = Math.min(width, x + radius + 1)
      const sum =
        (sums[bottom * stride + right] ?? 0) -
        (sums[top * stride + right] ?? 0) -
        (sums[bottom * stride + left] ?? 0) +
        (sums[top * stride + left] ?? 0)
      const index = y * width + x
      const ratio = (gray[index] ?? 0) / Math.max(48, sum / ((right - left) * (bottom - top)))
      const value =
        ratio >= 0.9 ? 255 : ratio <= 0.45 ? 0 : Math.round(((ratio - 0.45) / 0.45) * 255)
      const offset = index * 4
      data[offset] = data[offset + 1] = data[offset + 2] = value
      data[offset + 3] = 255
    }
    if (y % 32 === 31) yield
  }
}

export function flatFieldNormalizePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const bands = normalizeBands(data, width, height)
  while (!bands.next().done) {
    /* synchronous worker path */
  }
}
