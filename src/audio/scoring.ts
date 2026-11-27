export interface ReferenceGuide {
  step: number
  peaks: readonly number[]
  pitches: readonly number[]
}

export interface KaraokeScore {
  score: number | null
  coverage: number
}

const guideSilence = 0.024
const timingTolerance = 0.095

function unit(value: number) {
  return Math.max(0, Math.min(1, value))
}

function pitchMatch(reference: number, frequency: number) {
  const cents = 1200 * Math.log2(frequency / reference)
  const octaveDistance = Math.abs(cents - 1200 * Math.round(cents / 1200))
  return unit(1 - (octaveDistance - 40) / 90)
}

export function createScorer(guide: ReferenceGuide) {
  const { step, peaks, pitches } = guide
  const microphone = new Float32Array(peaks.length)
  const frequencies = new Float32Array(peaks.length)
  const radius = Math.floor(timingTolerance / step)
  const requiresPitch = pitches.some((pitch) => pitch > 0)
  let nextFrame = 0
  let expected = 0
  let covered = 0
  let points = 0
  let previousFrame = -1
  let previousLevel = 0
  let previousFrequency = 0

  function record(time: number, level: number, frequency: number) {
    if (time < 0) return
    const frame = Math.floor(time / step)
    if (frame >= microphone.length) return

    // Interpolate a brief gap when two consecutive input windows straddle a display frame.
    const gap = frame - previousFrame
    if (previousFrame >= 0 && gap > 1 && gap * step <= 0.08) {
      const steadyPitch = previousFrequency > 0 && frequency > 0
        && Math.abs(1200 * Math.log2(frequency / previousFrequency)) <= 50

      for (let index = previousFrame + 1; index < frame; index += 1) {
        const progress = (index - previousFrame) / gap
        microphone[index] = previousLevel + (level - previousLevel) * progress
        if (steadyPitch) frequencies[index] = previousFrequency + (frequency - previousFrequency) * progress
      }
    }

    microphone[frame] = Math.max(microphone[frame], level)
    if (frequency > 0) frequencies[frame] = frequency
    previousFrame = frame
    previousLevel = level
    previousFrequency = frequency
  }

  function grade(frame: number) {
    const peak = peaks[frame]
    const note = pitches[frame] || 0
    if (peak < guideSilence || (requiresPitch && note === 0)) return

    expected += 1
    let best = 0
    let voiced = false
    const first = Math.max(0, frame - radius)
    const last = Math.min(frequencies.length - 1, frame + radius)

    for (let index = first; index <= last; index += 1) {
      const frequency = frequencies[index]
      if (frequency === 0) continue

      voiced = true
      const distance = Math.abs(index - frame) * step
      const timing = 1 - Math.max(0, distance - 0.047) * 2
      const shape = unit(1 - (Math.abs(microphone[index] - peak) - 0.22))
      const match = note > 0 ? pitchMatch(note, frequency) * (0.82 + 0.18 * shape) : shape
      best = Math.max(best, match * timing)
    }

    if (voiced) covered += 1
    points += best
  }

  function advance(time: number) {
    // Wait for the final captured sample in each frame's tolerance window.
    const end = time === Infinity ? peaks.length - 1 : Math.floor(time / step) - radius - 1
    while (nextFrame <= end && nextFrame < peaks.length) {
      grade(nextFrame)
      nextFrame += 1
    }
  }

  function result(): KaraokeScore {
    return {
      score: expected ? Math.round((100 * points) / expected) : null,
      coverage: expected ? Math.round((100 * covered) / expected) : 0,
    }
  }

  return { microphone, record, advance, result }
}
