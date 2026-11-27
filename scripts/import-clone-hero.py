"""Prepare one Clone Hero song or recursively import a local song library."""

import argparse
from array import array
from bisect import bisect_right
from collections import defaultdict, deque
from concurrent.futures import ThreadPoolExecutor, as_completed
import configparser
from contextlib import ExitStack
from dataclasses import dataclass, field
from hashlib import sha256
from io import BytesIO
from itertools import zip_longest
import json
import math
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import unicodedata
from uuid import uuid4
import wave


SAMPLE_RATE = 48_000
CHANNELS = 2
GUIDE_STEP = 0.02
PREVIEW_LENGTH = 14.0
SOURCE_EXTENSIONS = (".opus", ".ogg", ".flac", ".wav", ".m4a", ".mp3")
INSTRUMENT_NAMES = {"song", "guitar", "rhythm", "bass", "keys", "drums", "crowd"}
COVER_NAMES = ("album.jpg", "album.jpeg", "album.png", "album.webp")
PACK_MARKERS = {"song.ini", "notes.mid", "notes.chart"}
PUBLISHED_FILES = {"backing.ogg", "backing.m4a", "preview.ogg", "preview.m4a", "album.jpg",
                   "guide.json", "song.json", "meta.json"}
MAX_ASSET_BYTES = 25 * 1024 * 1024


@dataclass
class SongPack:
    source: Path
    metadata: dict
    instruments: list[Path]
    lead: Path
    cover: Path
    preview_start: float
    lyrics: list
    notes: list


@dataclass
class MidiTrack:
    name: str = ""
    tempos: list = field(default_factory=list)
    lyrics: list = field(default_factory=list)
    notes: list = field(default_factory=list)


def read_byte(data):
    value = data.read(1)
    if not value:
        raise ValueError("Unexpected end of MIDI data.")
    return value[0]


def read_vlq(data):
    value = 0
    for _ in range(4):
        byte = read_byte(data)
        value = (value << 7) | (byte & 127)
        if byte < 128:
            return value
    raise ValueError("Invalid MIDI variable-length value.")


def read_text(payload):
    try:
        return payload.decode("utf-8")
    except UnicodeDecodeError:
        return payload.decode("cp1252", errors="replace")


def read_track(data):
    track = MidiTrack()
    active = defaultdict(deque)
    tick = 0
    previous = None
    while data.tell() < len(data.getbuffer()):
        tick += read_vlq(data)
        status = read_byte(data)
        if status < 0x80:
            if previous is None:
                raise ValueError("MIDI channel event is missing a status byte.")
            data.seek(-1, 1)
            status = previous
        if status == 0xFF:
            kind = read_byte(data)
            payload = data.read(read_vlq(data))
            if kind == 0x2F:
                break
            if kind == 0x03:
                track.name = read_text(payload)
            elif kind in (0x01, 0x05):
                track.lyrics.append((tick, read_text(payload)))
            elif kind == 0x51:
                track.tempos.append((tick, int.from_bytes(payload, "big")))
        elif status in (0xF0, 0xF7):
            data.read(read_vlq(data))
            previous = None
        else:
            previous = status
            kind = status & 0xF0
            note = read_byte(data)
            velocity = read_byte(data) if kind not in (0xC0, 0xD0) else 0
            key = (status & 0x0F, note)
            if kind == 0x90 and velocity:
                active[key].append(tick)
            elif kind in (0x80, 0x90) and active[key]:
                start = active[key].popleft()
                track.notes.append((start, tick, note))
    return track


def read_midi(path):
    with path.open("rb") as stream:
        magic, size = struct.unpack(">4sI", stream.read(8))
        if magic != b"MThd" or size < 6:
            raise ValueError("Invalid MIDI header in notes.mid.")
        _, track_count, division = struct.unpack(">HHH", stream.read(6))
        if not division or division & 0x8000:
            raise ValueError("The MIDI chart must use ticks per quarter note.")
        stream.read(size - 6)
        tracks = []
        for _ in range(track_count):
            magic, size = struct.unpack(">4sI", stream.read(8))
            if magic != b"MTrk":
                raise ValueError("Invalid track chunk in notes.mid.")
            tracks.append(read_track(BytesIO(stream.read(size))))
    return division, tracks


def midi_clock(division, tracks, offset):
    tempos = {0: 500_000}
    for track in tracks:
        tempos.update(track.tempos)
    ticks = sorted(tempos)
    seconds = [offset]
    for previous, current in zip(ticks, ticks[1:]):
        seconds.append(seconds[-1] + (current - previous) * tempos[previous] / (division * 1e6))

    def convert(tick):
        index = bisect_right(ticks, tick) - 1
        time = seconds[index] + (tick - ticks[index]) * tempos[ticks[index]] / (division * 1e6)
        return round(max(0, time), 4)

    return convert


def phrase_words(events, phrase_end, note_ends, to_seconds):
    words = []
    join_previous = False
    for index, (tick, token) in enumerate(events):
        next_tick = events[index + 1][0] if index + 1 < len(events) else phrase_end
        start = to_seconds(tick)
        end = to_seconds(note_ends.get(tick, next_tick))
        if token == "+":
            if words:
                words[-1]["end"] = end
            continue
        clean = token.translate(str.maketrans({"_": " ", "§": " ", "=": "-", "#": None,
                                               "^": None, "*": None, "%": None, "$": None, "/": None}))
        if clean.endswith("-") and "=" not in token:
            clean = clean[:-1]
        if not clean:
            continue
        if join_previous and words:
            words[-1]["text"] += clean
            words[-1]["end"] = end
        else:
            words.append({"start": start, "end": end, "text": clean})
        join_previous = token.rstrip("#^*%$/").endswith(("-", "="))
    return words


def read_vocals(midi_path, offset):
    division, tracks = read_midi(midi_path)
    track = next((item for item in tracks if item.name.strip().upper() == "PART VOCALS"), None)
    if track is None:
        raise ValueError("notes.mid is missing a PART VOCALS track.")
    to_seconds = midi_clock(division, tracks, offset)
    raw_notes = sorted(note for note in track.notes if 36 <= note[2] <= 84)
    phrases = sorted({(start, end) for start, end, note in track.notes if note in (105, 106)})
    events = dict((tick, text.strip()) for tick, text in track.lyrics
                  if text.strip() and not text.startswith("["))
    note_ends = {start: end for start, end, _ in raw_notes}
    lines = []
    for start, end in phrases:
        words = phrase_words(sorted((tick, token) for tick, token in events.items()
                                    if start <= tick < end), end, note_ends, to_seconds)
        if words:
            lines.append({"start": words[0]["start"], "end": words[-1]["end"],
                          "text": " ".join(word["text"] for word in words), "words": words})
    notes = [{"start": to_seconds(start), "end": to_seconds(end), "midi": note}
             for start, end, note in raw_notes if not set("#^*").intersection(events.get(start, ""))]
    if not lines:
        raise ValueError("PART VOCALS must contain timed lyrics.")
    return lines, notes


def read_chart_vocals(chart_path, offset):
    sections = defaultdict(list)
    section = ""
    for raw_line in read_text(chart_path.read_bytes()).lstrip("\ufeff").splitlines():
        line = raw_line.strip()
        if line.startswith("[") and line.endswith("]"):
            section = line[1:-1].casefold()
        elif "=" in line:
            key, value = line.split("=", 1)
            sections[section].append((key.strip(), value.strip().strip('"')))

    settings = {key.casefold(): value for key, value in sections["song"]}
    resolution = int(settings.get("resolution", "192"))
    chart_offset = float(settings.get("offset", "0")) + offset
    if resolution <= 0 or not math.isfinite(chart_offset):
        raise ValueError("notes.chart contains an invalid resolution or offset")
    track = MidiTrack()
    for tick, value in sections["synctrack"]:
        if value.startswith("B "):
            bpm = int(value[2:])
            if bpm <= 0:
                raise ValueError("notes.chart contains a nonpositive tempo")
            track.tempos.append((int(tick), 60_000_000_000 / bpm))
    to_seconds = midi_clock(resolution, [track], chart_offset)
    lines = []
    phrase = None
    for tick, value in sections["events"]:
        if not value.startswith('E "'):
            continue
        event = value[3:]
        if event == "phrase_start":
            phrase = []
        elif event == "phrase_end" and phrase is not None:
            words = phrase_words(phrase, int(tick), {}, to_seconds)
            if words:
                lines.append({"start": words[0]["start"], "end": words[-1]["end"],
                              "text": " ".join(word["text"] for word in words), "words": words})
            phrase = None
        elif event.startswith("lyric ") and phrase is not None:
            phrase.append((int(tick), event[6:].replace(r'\"', '"')))
    if not lines:
        raise ValueError("notes.chart has no timed vocal lyric phrases")
    return lines, []


def transcode(ffmpeg, source, target, *options):
    run_ffmpeg(ffmpeg, source, target, "-map", "0:a:0", "-ac", str(CHANNELS),
               "-ar", str(SAMPLE_RATE), *options)


def run_ffmpeg(ffmpeg, source, target, *options):
    result = subprocess.run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-y", "-i",
                             str(source), "-map_metadata", "-1", *options, str(target)],
                            capture_output=True, text=True, encoding="utf-8", errors="replace")
    if result.returncode:
        failure = result.stderr.strip().splitlines()
        raise ValueError(f"FFmpeg could not process {source.name}: "
                         f"{failure[-1] if failure else 'unknown FFmpeg error'}")


def read_samples(reader, frames):
    samples = array("h")
    samples.frombytes(reader.readframes(frames))
    return samples


def mix_stems(stems, destination, start_time=0, duration=None, gain=0.62, fade=False):
    start_frame = round(start_time * SAMPLE_RATE)
    peak = 0
    with ExitStack() as stack:
        readers = [stack.enter_context(wave.open(str(stem), "rb")) for stem in stems]
        output = stack.enter_context(wave.open(str(destination), "wb"))
        output.setparams((CHANNELS, 2, SAMPLE_RATE, 0, "NONE", "not compressed"))
        for reader in readers:
            reader.setpos(min(start_frame, reader.getnframes()))
        remaining = max(reader.getnframes() for reader in readers) - start_frame
        if duration is not None:
            remaining = min(remaining, round(duration * SAMPLE_RATE))
        frame_count = remaining
        sample_index = 0
        fade_in = SAMPLE_RATE * CHANNELS * 0.13
        fade_out = SAMPLE_RATE * CHANNELS * 0.45
        while remaining:
            length = min(SAMPLE_RATE, remaining)
            chunks = [read_samples(reader, length) for reader in readers]
            mixed = array("i", (sum(values) for values in zip_longest(*chunks, fillvalue=0)))
            peak = max(peak, abs(min(mixed)), max(mixed))
            if fade:
                for index, value in enumerate(mixed, sample_index):
                    envelope = min(1, index / fade_in, (frame_count * CHANNELS - index) / fade_out)
                    mixed[index - sample_index] = round(value * envelope)
            output.writeframesraw(array("h", (max(-32768, min(32767, round(value * gain)))
                                               for value in mixed)).tobytes())
            sample_index += len(mixed)
            remaining -= length
    return frame_count / SAMPLE_RATE, peak * gain


def estimate_pitch(vocals, frame_count):
    script = Path(__file__).with_name("extract-vocal-pitch.mjs").resolve()
    detection = subprocess.run(["node", str(script), str(vocals), str(frame_count)], capture_output=True,
                               text=True, encoding="utf-8", errors="replace")
    if detection.returncode:
        details = detection.stderr.strip().splitlines()
        raise ValueError(f"Could not estimate vocal pitch: {details[0] if details else 'unknown error'}")
    frames = json.loads(detection.stdout)
    if not isinstance(frames, list) or len(frames) != frame_count:
        raise ValueError("Vocal pitch analysis returned an unexpected frame count")
    return frames


def make_guide(vocals, notes, duration, lyrics=()):
    frame_size = round(SAMPLE_RATE * GUIDE_STEP)
    frame_count = math.ceil(duration / GUIDE_STEP)
    inferred = None if notes else estimate_pitch(vocals, frame_count)
    targets = notes if inferred is None else lyrics
    peaks = []
    pitches = []
    note_index = 0
    with wave.open(str(vocals), "rb") as input_audio:
        for index in range(frame_count):
            samples = read_samples(input_audio, frame_size)
            peaks.append(max(abs(min(samples)), max(samples)) if samples else 0)
            center = (index + 0.5) * GUIDE_STEP
            while note_index < len(targets) and targets[note_index]["end"] <= center:
                note_index += 1
            note = targets[note_index] if note_index < len(targets) else None
            hz = 0
            if note and note["start"] <= center:
                hz = inferred[index] if inferred is not None else 440 * 2 ** ((note["midi"] - 69) / 12)
            pitches.append(round(hz, 2))
    active_peaks = sorted(peak for peak, pitch in zip(peaks, pitches) if pitch and peak)
    reference_peak = active_peaks[round((len(active_peaks) - 1) * 0.98)] if active_peaks else 32768
    normalized = [round(min(1, peak / reference_peak), 4) for peak in peaks]
    return {"step": GUIDE_STEP, "peaks": normalized, "pitches": pitches}


def notes_from_frames(pitches):
    notes = []
    for index, frequency in enumerate(pitches):
        if not frequency:
            continue
        midi = round(69 + 12 * math.log2(frequency / 440))
        start = round(index * GUIDE_STEP, 4)
        end = round((index + 1) * GUIDE_STEP, 4)
        if notes and notes[-1]["midi"] == midi and notes[-1]["end"] == start:
            notes[-1]["end"] = end
        else:
            notes.append({"start": start, "end": end, "midi": midi})
    return notes


def inspect_pack(source, preview_override=None):
    files = {path.name.casefold(): path for path in sorted(source.iterdir()) if path.is_file()}
    source_audio = sorted((path for path in files.values() if path.suffix.casefold() in SOURCE_EXTENSIONS),
                          key=lambda path: SOURCE_EXTENSIONS.index(path.suffix.casefold()))
    stems = {}
    for path in source_audio:
        if path.stat().st_size:
            stems.setdefault(path.stem.casefold(), path)
    instruments = [path for name, path in sorted(stems.items())
                   if name in INSTRUMENT_NAMES or re.fullmatch(r"drums_\d+", name)]
    lead = stems.get("vocals")
    cover = next((files[name] for name in COVER_NAMES if name in files and files[name].stat().st_size), None)
    problems = []
    if "song.ini" not in files:
        problems.append("Missing song.ini metadata")
    if lead is None:
        problems.append("Missing isolated vocals stem")
    if not any(path.stem.casefold() != "crowd" for path in instruments):
        problems.append("Missing accompaniment stems")
    if cover is None:
        problems.append("Missing supported album cover")
    if not PACK_MARKERS.intersection(files.keys() - {"song.ini"}):
        problems.append("Missing notes.mid or notes.chart")
    if problems:
        raise ValueError(" | ".join(problems))

    settings = configparser.ConfigParser(interpolation=None, strict=False)
    settings.read_string(read_text(files["song.ini"].read_bytes()).lstrip("\ufeff"))
    section = next((settings[key] for key in settings.sections() if key.casefold() == "song"), None)
    if section is None or not all(section.get(key, "").strip() for key in ("name", "artist")):
        raise ValueError("song.ini must contain [song] title and artist")
    offset = section.getfloat("delay", fallback=0) / 1000
    if not math.isfinite(offset):
        raise ValueError("song.ini delay must be finite")
    if "notes.mid" in files:
        try:
            lyrics, notes = read_vocals(files["notes.mid"], offset)
        except (ValueError, struct.error):
            if "notes.chart" not in files:
                raise
            lyrics, notes = read_chart_vocals(files["notes.chart"], offset)
    else:
        lyrics, notes = read_chart_vocals(files["notes.chart"], offset)
    if not all(0 <= item["start"] < item["end"] for item in [*lyrics, *notes]):
        raise ValueError("Vocal chart contains an invalid lyric or note time range")
    preview_start = preview_override
    if preview_start is None:
        preview_start = section.getfloat("preview_start_time", fallback=-1) / 1000
    if preview_start < 0 or not math.isfinite(preview_start):
        preview_start = max(0, lyrics[len(lyrics) // 3]["start"] - 0.45)
    year = re.search(r"\b\d{4}\b", section.get("year", ""))
    metadata = {"title": section["name"].strip(), "artist": section["artist"].strip(),
                "album": section.get("album", ""), "year": int(year[0]) if year else 0,
                "genre": section.get("genre", "")}
    return SongPack(source, metadata, instruments, lead, cover, preview_start, lyrics, notes)


def source_folders(root):
    for directory, children, files in os.walk(root):
        children[:] = sorted((name for name in children if not is_link(Path(directory) / name)),
                             key=str.casefold)
        if PACK_MARKERS.intersection(name.casefold() for name in files):
            yield Path(directory)


def slug(value):
    plain = unicodedata.normalize("NFKD", value.translate(str.maketrans({"'": None, "’": None})))
    slugged = re.sub(r"[^a-z0-9]+", "-", plain.encode("ascii", "ignore").decode().lower()).strip("-")
    slugged = slugged[:80].rstrip("-") or "musica"
    if re.fullmatch(r"con|prn|aux|nul|(com|lpt)[1-9]", slugged):
        return f"song-{slugged}"
    return slugged


def is_link(path):
    return path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction())


def existing_songs(output):
    if not output.is_dir():
        return {}
    existing = {}
    for path in sorted(output.iterdir()):
        existing[path.name.casefold()] = (path.name, {})
        prepared = path / "song.json"
        if not is_link(path) and prepared.is_file():
            try:
                data = json.loads(prepared.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                continue
            if isinstance(data, dict) and data.get("id") == path.name:
                existing[path.name.casefold()] = (path.name, data)
    return existing


def song_identity(metadata):
    return tuple(str(metadata.get(name, "")).casefold() for name in ("title", "artist"))


def plan_ids(packs, source_root, output):
    existing = existing_songs(output)
    taken = set(existing)
    titles = defaultdict(int)
    for pack in packs:
        titles[slug(pack.metadata["title"])] += 1
    planned = []
    for pack in packs:
        relative = pack.source.relative_to(source_root).as_posix()
        key = sha256(relative.casefold().encode("utf-8")).hexdigest()[:16]
        title = slug(pack.metadata["title"])
        artist = slug(pack.metadata["artist"])
        identity = song_identity(pack.metadata)
        old = next((name for name, data in existing.values()
                    if data.get("sourceKey") == key and song_identity(data) == identity), None)
        if old is None:
            legacy_name, legacy = existing.get(title, (title, {}))
            if not legacy.get("sourceKey") and song_identity(legacy) == identity:
                old = legacy_name
        if old is not None:
            song_id = old
            existing.pop(song_id.casefold())
        else:
            song_id = title if titles[title] == 1 and title not in taken else f"{title}-{artist}"
            if song_id in taken:
                song_id = f"{song_id}-{key}"
            suffix = 2
            base = song_id
            while song_id in taken:
                song_id = f"{base}-{suffix}"
                suffix += 1
        taken.add(song_id.casefold())
        planned.append((pack, output / song_id, key))
    return planned


def install_song(prepared, output):
    if is_link(output) or (output.exists() and not output.is_dir()):
        raise ValueError(f"Import target is not a regular song directory: {output.name}")
    if not output.exists():
        prepared.rename(output)
        return

    owned = PUBLISHED_FILES | {f"vocals{extension}" for extension in SOURCE_EXTENSIONS}
    for path in output.iterdir():
        if path.name.casefold() in owned:
            continue
        destination = prepared / path.name
        if path.is_dir() and not is_link(path):
            shutil.copytree(path, destination, symlinks=True)
        else:
            shutil.copy2(path, destination, follow_symlinks=False)
    backup = output.parent / f".song-backup-{uuid4().hex}"
    output.rename(backup)
    try:
        prepared.rename(output)
    except BaseException:
        backup.rename(output)
        raise
    try:
        shutil.rmtree(backup)
    except OSError as error:
        print(f"Warning: previous version remains at {backup}: {error}", file=sys.stderr)


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")


def import_song(pack, output, ffmpeg, source_key=None):
    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix="karaoke-song-", dir=output.parent) as temp:
        scratch = Path(temp)
        stems = []
        for index, path in enumerate([*pack.instruments, pack.lead]):
            destination = scratch / f"stem-{index}.wav"
            transcode(ffmpeg, path, destination, "-c:a", "pcm_s16le")
            with wave.open(str(destination), "rb") as decoded:
                if not decoded.getnframes():
                    raise ValueError(f"Empty audio stem: {path.name}")
            stems.append(destination)

        backing = scratch / "backing.wav"
        duration, backing_peak = mix_stems(stems, backing)
        if not duration or not backing_peak:
            raise ValueError("The mixed accompaniment is silent")
        if max(item["end"] for item in [*pack.notes, *pack.lyrics]) > duration + 0.1:
            raise ValueError("Vocal chart extends past the end of the decoded audio")
        gain = 0.62
        if backing_peak >= 32768:
            gain *= 0.9 * 32767 / backing_peak
            duration, _ = mix_stems(stems, backing, gain=gain)
        preview = scratch / "preview.wav"
        preview_start = min(pack.preview_start, max(0, duration - PREVIEW_LENGTH))
        preview_duration, _ = mix_stems(stems, preview, preview_start, PREVIEW_LENGTH, gain=gain, fade=True)

        result = scratch / "result"
        result.mkdir()
        for source_wav in (backing, preview):
            transcode(ffmpeg, source_wav, result / f"{source_wav.stem}.ogg", "-c:a", "libopus",
                      "-b:a", "160k")
            transcode(ffmpeg, source_wav, result / f"{source_wav.stem}.m4a", "-c:a", "aac",
                      "-b:a", "192k", "-movflags", "+faststart")
        with pack.cover.open("rb") as image:
            jpeg = image.read(3) == b"\xff\xd8\xff"
        if jpeg:
            shutil.copyfile(pack.cover, result / "album.jpg")
        else:
            run_ffmpeg(ffmpeg, pack.cover, result / "album.jpg", "-frames:v", "1", "-q:v", "3")
        if pack.lead.stat().st_size <= MAX_ASSET_BYTES:
            shutil.copyfile(pack.lead, result / f"vocals{pack.lead.suffix.lower()}")
        guide = make_guide(stems[-1], pack.notes, duration, pack.lyrics)
        if not any(guide["pitches"]) or not any(guide["peaks"]):
            raise ValueError("The lead vocal has no usable voiced reference")
        notes = pack.notes or notes_from_frames(guide["pitches"])
        meta = {"id": output.name, **pack.metadata, "duration": round(duration, 3),
                "preview": {"start": 0, "duration": round(preview_duration, 3)}}
        if source_key is not None:
            meta["sourceKey"] = source_key
        write_json(result / "guide.json", guide)
        write_json(result / "song.json", {**meta, "lyrics": pack.lyrics, "notes": notes})
        write_json(result / "meta.json", meta)
        for name in PUBLISHED_FILES:
            size = (result / name).stat().st_size
            if not 0 < size <= MAX_ASSET_BYTES:
                raise ValueError(f"{name} is empty or exceeds Cloudflare's 25 MiB file limit")
        install_song(result, output)
    return {"duration": round(duration, 3), "phrases": len(pack.lyrics), "notes": len(notes)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="Clone Hero song folder or, with --batch, library root")
    parser.add_argument("output", type=Path, help="Song output directory or, with --batch, catalog root")
    parser.add_argument("--batch", action="store_true", help="Recursively discover song packs")
    parser.add_argument("--scan", action="store_true", help="Inspect compatibility without converting audio")
    parser.add_argument("--report", type=Path, help="Optional JSON report of imported or skipped packs")
    parser.add_argument("--jobs", type=int, default=1, help="Number of independent songs to prepare at once")
    parser.add_argument("--ffmpeg", help="Path to the FFmpeg executable")
    parser.add_argument("--preview-start", type=float, help="Override the single-song preview start time")
    args = parser.parse_args()
    source = args.source.resolve()
    output = args.output.resolve()
    if not source.is_dir():
        parser.error(f"Source directory does not exist: {source}")
    if output == source or source in output.parents or output in source.parents or is_link(args.output):
        parser.error("The output directory must be separate from and must not link to the original library.")
    if args.report and (args.report.resolve() == source or source in args.report.resolve().parents):
        parser.error("The report must be written outside the original library.")
    if args.batch and args.preview_start is not None:
        parser.error("--preview-start applies to one song at a time.")
    if not 1 <= args.jobs <= 12:
        parser.error("--jobs must be between 1 and 12.")
    ffmpeg = args.ffmpeg or shutil.which("ffmpeg")
    if not args.scan and not ffmpeg:
        parser.error("Install FFmpeg with libopus or pass the executable path with --ffmpeg.")
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(errors="backslashreplace")

    ready, report = [], []
    source_paths = source_folders(source) if args.batch else [source]
    errors = (OSError, ValueError, KeyError, configparser.Error, struct.error, wave.Error)
    for folder in source_paths:
        try:
            ready.append(inspect_pack(folder, args.preview_start))
        except errors as error:
            report.append({"source": folder.relative_to(source).as_posix(), "status": "skipped", "reason": str(error)})
            print(f"Skipped {folder.name}: {error}", flush=True)
    planned = plan_ids(ready, source, output) if args.batch else [(pack, output, None) for pack in ready]
    if args.scan:
        for pack, destination, _ in planned:
            report.append({"source": pack.source.relative_to(source).as_posix(), "id": destination.name,
                           "status": "compatible", "title": pack.metadata["title"]})
            print(f"Compatible {destination.name}: {pack.metadata['title']}")
    else:
        with ThreadPoolExecutor(max_workers=args.jobs) as executor:
            tasks = {executor.submit(import_song, pack, destination, ffmpeg, key): (pack, destination)
                     for pack, destination, key in planned}
            for task in as_completed(tasks):
                pack, destination = tasks[task]
                entry = {"source": pack.source.relative_to(source).as_posix(), "id": destination.name,
                         "title": pack.metadata["title"]}
                try:
                    entry.update(task.result(), status="imported")
                    print(f"Imported {entry['title']}: {entry['duration']:.2f}s, {entry['phrases']} phrases, "
                          f"{entry['notes']} notes.", flush=True)
                except errors as error:
                    entry.update(status="failed", reason=str(error))
                    print(f"Failed {entry['title']}: {error}", flush=True)
                report.append(entry)
    included = sum(entry["status"] in ("compatible", "imported") for entry in report)
    failed = sum(entry["status"] == "failed" for entry in report)
    skipped = len(report) - included - failed
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        write_json(args.report, {"included": included, "skipped": skipped, "failed": failed,
                                 "songs": sorted(report, key=lambda entry: entry["source"].casefold())})
    print(f"{included} {'compatible' if args.scan else 'imported'}, {skipped} skipped, {failed} failed.")
    return int(failed > 0 or not included)


if __name__ == "__main__":
    raise SystemExit(main())
