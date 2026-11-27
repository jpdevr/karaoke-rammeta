import { readFileSync } from 'node:fs'
import { PitchDetector } from 'pitchy'

const sampleRate = 48_000
const frameSamples = sampleRate * 0.02
const windowSamples = 3072

function readWave(buffer) {
  if (buffer.length < 12 || buffer.toString('ascii', 0, 4) !== 'RIFF'
    || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('Expected a RIFF WAV file.')
  }

  const end = buffer.readUInt32LE(4) + 8
  if (end < 12 || end > buffer.length) throw new Error('The WAV file is truncated.')

  let format
  let data
  for (let offset = 12; offset + 8 <= end;) {
    const id = buffer.toString('ascii', offset, offset + 4)
    const length = buffer.readUInt32LE(offset + 4)
    const start = offset + 8
    if (start + length > end) throw new Error(`The WAV ${id} chunk is truncated.`)
    if (id === 'fmt ') format = buffer.subarray(start, start + length)
    if (id === 'data') data = buffer.subarray(start, start + length)
    offset = start + length + (length % 2)
  }

  if (!format || format.length < 16 || !data) throw new Error('The WAV file has no format or audio data.')
  const encoding = format.readUInt16LE(0)
  const channels = format.readUInt16LE(2)
  const rate = format.readUInt32LE(4)
  const blockAlign = format.readUInt16LE(12)
  const bits = format.readUInt16LE(14)
  const extensiblePcm = encoding === 0xfffe && format.length >= 40
    && format.readUInt16LE(16) >= 22 && format.readUInt16LE(18) === 16
    && format.toString('hex', 24, 40) === '0100000000001000800000aa00389b71'
  if ((encoding !== 1 && !extensiblePcm) || (channels !== 1 && channels !== 2)
    || rate !== sampleRate || bits !== 16 || blockAlign !== channels * 2 || data.length % blockAlign !== 0) {
    throw new Error('Expected 48 kHz, 16-bit PCM WAV with one or two channels.')
  }

  const samples = new Float32Array(data.length / blockAlign)
  for (let index = 0; index < samples.length; index += 1) {
    const offset = index * blockAlign
    const left = data.readInt16LE(offset)
    samples[index] = channels === 1 ? left / 32768 : (left + data.readInt16LE(offset + 2)) / 65536
  }
  return samples
}

function measureFrameLevels(samples, count) {
  const levels = new Float32Array(count)
  for (let frame = 0; frame < count; frame += 1) {
    const start = frame * frameSamples
    const end = Math.min(samples.length, start + frameSamples)
    let sum = 0
    let squares = 0
    for (let index = start; index < end; index += 1) {
      const value = samples[index]
      sum += value
      squares += value * value
    }
    const mean = sum / frameSamples
    levels[frame] = Math.sqrt(Math.max(0, squares / frameSamples - mean * mean))
  }
  return levels
}

function findPitches(samples, frameCount) {
  const count = Math.min(frameCount, Math.ceil(samples.length / frameSamples))
  const levels = measureFrameLevels(samples, count)
  const activeLevels = levels.filter((level) => level > 0.0005).sort()
  const loudFrame = activeLevels[Math.floor(activeLevels.length * 0.9)] ?? 0
  const levelFloor = Math.max(0.0025, loudFrame * 0.035)
  const pitches = Array(frameCount).fill(0)
  const window = new Float32Array(windowSamples)
  const detector = PitchDetector.forFloat32Array(windowSamples)

  for (let frame = 0; frame < count; frame += 1) {
    if (levels[frame] < levelFloor) continue

    // Center a longer detection window on the same 20 ms frame as the waveform.
    const offset = frame * frameSamples + (frameSamples - windowSamples) / 2
    let sum = 0
    for (let index = 0; index < windowSamples; index += 1) {
      const value = samples[offset + index] ?? 0
      window[index] = value
      sum += value
    }
    const mean = sum / windowSamples
    for (let index = 0; index < windowSamples; index += 1) window[index] -= mean

    const [frequency, clarity] = detector.findPitch(window, sampleRate)
    if (clarity >= 0.8 && frequency >= 65 && frequency <= 1050) {
      pitches[frame] = Math.round(frequency * 100) / 100
    }
  }
  return pitches
}

try {
  const [file, count] = process.argv.slice(2)
  const frameCount = Number(count)
  if (!file || !Number.isSafeInteger(frameCount) || frameCount < 1) {
    throw new Error('Usage: node scripts/extract-vocal-pitch.mjs <decoded-pcm-wav> <frameCount>')
  }
  const samples = readWave(readFileSync(file))
  process.stdout.write(JSON.stringify(findPitches(samples, frameCount)))
} catch (error) {
  process.stderr.write(`${error.message}\n`)
  process.exitCode = 1
}
