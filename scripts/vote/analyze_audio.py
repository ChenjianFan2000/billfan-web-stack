#!/usr/bin/env python3
"""Build the deterministic finale score from the supplied recording.

Usage: python scripts/vote/analyze_audio.py /path/to/song.mp3 [output.json]
Offline dependencies: ffmpeg, Python 3, numpy, scipy. Production needs none of these.
The source recording is never copied into the site. Energy, spectral colour and
percussion bands are acoustic measurements, not semantic emotion recognition or
isolated instruments. Four tracked beats define a visual phrase; these are not
asserted lyric/downbeat timestamps. --bpm can override tempo after rehearsal.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
from scipy import ndimage, signal


def unit_range(values: np.ndarray, low: float = 7, high: float = 96) -> np.ndarray:
    floor, ceiling = np.percentile(values, [low, high])
    return np.clip((values - floor) / (ceiling - floor + 1e-12), 0, 1)


def analyze(source: Path, bpm_override: float | None = None) -> dict:
    sample_rate = 22050
    audio = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', str(source), '-f', 'f32le', '-ac', '1',
         '-ar', str(sample_rate), 'pipe:1'], check=True, stdout=subprocess.PIPE,
    ).stdout
    samples = np.frombuffer(audio, dtype='<f4')
    if len(samples) < sample_rate:
        raise ValueError('The recording must contain at least one second of audio.')
    duration = len(samples) / sample_rate
    hop, window = 220, 2048
    frequencies, times, spectrum = signal.stft(
        samples, fs=sample_rate, nperseg=window, noverlap=window-hop,
        boundary='zeros', padded=True,
    )
    magnitude = np.abs(spectrum)
    frame_rate = sample_rate / hop

    # Suppress sustained harmonics before measuring positive spectral flux.
    # This keeps a held vocal/guitar note from impersonating a new drum attack.
    harmonic_floor = ndimage.median_filter(magnitude, size=(1, 31))
    percussive = np.maximum(magnitude - harmonic_floor, 0)
    compressed = np.log1p(percussive * 1000)
    flux = np.maximum(0, np.diff(compressed, axis=1, prepend=compressed[:, :1]))
    masks = [(frequencies >= 35) & (frequencies <= 180),
             (frequencies > 180) & (frequencies <= 2500),
             (frequencies > 2500) & (frequencies <= 10000)]
    band_flux = np.asarray([flux[mask].mean(axis=0) for mask in masks])
    onset = .45 * band_flux[0] + .35 * band_flux[1] + .20 * band_flux[2]
    onset = np.maximum(0, onset - ndimage.median_filter(onset, size=101) * .6)
    onset /= np.std(onset) + 1e-12
    ac = signal.correlate(onset, onset, mode='full', method='fft')[len(onset)-1:]
    candidates = []
    for tempo in np.arange(70, 181, .05):
        lag = frame_rate * 60 / tempo
        score = sum(np.interp(lag * multiple, np.arange(len(ac)), ac) * weight
                    for multiple, weight in [(1, 1), (2, .5), (3, .25), (4, .15)])
        candidates.append((score, float(tempo)))
    estimated = max(candidates)[1]
    bpm = float(bpm_override) if bpm_override is not None else estimated
    period = 60 / bpm
    phase_options = np.arange(0, period, 1 / frame_rate / 4)
    phase = max(phase_options, key=lambda offset: np.interp(
        np.arange(offset, duration, period), times, onset).sum())

    # STFT flux can anticipate an attack because its window straddles the attack.
    # Refine each detection against a short, centred sample-domain RMS rise. Do
    # not add half a window to all timestamps: that would delay the whole show.
    fast_rms = np.sqrt(np.maximum(ndimage.uniform_filter1d(
        samples * samples, size=max(3, int(sample_rate * .004))), 0))
    delta = max(1, int(sample_rate * .002))
    rise = np.maximum(fast_rms - np.r_[np.zeros(delta), fast_rms[:-delta]], 0)
    rise = ndimage.uniform_filter1d(rise, size=max(3, int(sample_rate * .001)))

    def attack_time(at: float) -> float:
        start = max(0, int((at - .015) * sample_rate))
        stop = min(len(samples), int((at + .045) * sample_rate))
        if stop <= start:
            return float(np.clip(at, 0, duration))
        return (start + int(np.argmax(rise[start:stop]))) / sample_rate

    # Dynamic programming follows local tempo, rather than a fixed BPM timer.
    pulse = signal.convolve(onset, signal.windows.gaussian(7, 1), mode='same')
    pulse /= np.std(pulse) + 1e-12
    expected = period * frame_rate
    minimum, maximum = max(1, int(expected * .6)), int(expected * 1.6) + 1
    cumulative = np.zeros(len(pulse))
    previous = np.full(len(pulse), -1, dtype=int)
    for index in range(len(pulse)):
        lags = np.arange(minimum, min(maximum, index + 1))
        if len(lags):
            options = cumulative[index-lags] - 35 * np.log(lags/expected) ** 2
            best = int(np.argmax(options))
            if options[best] > 0:
                previous[index] = index - lags[best]
                cumulative[index] = options[best]
        cumulative[index] += pulse[index]
    last_region = max(0, len(pulse) - int(frame_rate * 2))
    cursor = last_region + int(np.argmax(cumulative[last_region:]))
    beat_frames = []
    while cursor >= 0:
        beat_frames.append(cursor)
        cursor = previous[cursor]
    beat_frames.reverse()
    beats = sorted(set(round(attack_time(float(times[index])), 3)
                       for index in beat_frames if times[index] < duration))

    # Transients are independent of the beat clock: fills, offbeats and omitted
    # kicks matter. The strength is recorded, never a random visual impulse.
    normalized_onset = np.clip(onset / (np.percentile(onset, 98) + 1e-12), 0, 1)
    normalized_flux = np.asarray([
        np.clip(band / (np.percentile(band, 98) + 1e-12), 0, 1)
        for band in band_flux])
    peaks, _ = signal.find_peaks(
        normalized_onset, distance=int(frame_rate * .12),
        prominence=.17, height=.20,
    )
    hits = []
    for index in peaks:
        if times[index] >= duration:
            continue
        at = round(attack_time(float(times[index])), 3)
        low, middle, high = normalized_flux[:, index]
        strength = float(normalized_onset[index])
        kick = float(low)
        snare = float(np.sqrt(middle * high))
        row = [at, round(strength, 3), round(kick, 3), round(snare, 3), round(float(high), 3)]
        if hits and at - hits[-1][0] < .08:
            if strength > hits[-1][1]:
                hits[-1] = row
        else:
            hits.append(row)

    power = magnitude ** 2
    energy = unit_range(np.sqrt(power.sum(axis=0)))
    centroid = (magnitude * frequencies[:, None]).sum(axis=0) / (magnitude.sum(axis=0) + 1e-12)
    brightness = unit_range(centroid, 10, 90)
    bands = np.asarray([unit_range(np.sqrt(power[mask].sum(axis=0))) for mask in masks])
    features = np.vstack([energy, brightness, bands])
    smooth_features = np.clip(ndimage.uniform_filter1d(features, size=25, axis=1), 0, 1)
    sample_times = list(np.arange(0, duration, .25)) + [duration]
    cues = [[round(float(at), 3)] + [round(float(np.interp(at, times, feature)), 3)
            for feature in smooth_features] for at in sample_times]

    # Four-beat visual phrases supply deliberate half-line colour sweeps. Their
    # intensity and contrast come from this recording, not an elapsed-time hue
    # oscillator. Phrase boundaries are musical grouping, not a lyric alignment.
    boundaries = [0.] + [beat for beat in beats[4::4] if beat < duration - .2] + [round(duration, 3)]
    phrases = []
    prior = None
    for start, end in zip(boundaries, boundaries[1:]):
        selected = (times >= start) & (times < end)
        mean = features[:, selected].mean(axis=1) if np.any(selected) else np.zeros(5)
        contrast = 0. if prior is None else float(np.clip(np.abs(mean-prior).dot([.35, .2, .2, .1, .15]) * 2.7, 0, 1))
        phrases.append([round(start, 3), round(end, 3), round(float(mean[0]), 3),
                        round(float(mean[1]), 3), round(contrast, 3)])
        prior = mean

    # Section accents compare longer contexts around each phrase boundary. The
    # result marks acoustic arrangement changes, not named verses/choruses.
    novelty = []
    for start, *_ in phrases:
        left = (times >= start - 2.5) & (times < start - .15)
        right = (times >= start + .15) & (times < start + 2.5)
        if start < 3 or start > duration - 3 or not (np.any(left) and np.any(right)):
            novelty.append(0.)
            continue
        difference = features[:, right].mean(axis=1) - features[:, left].mean(axis=1)
        novelty.append(float(np.abs(difference).dot([.4, .15, .2, .1, .15])))
    novelty = np.asarray(novelty)
    novelty /= np.percentile(novelty, 95) + 1e-12
    accent_indices, _ = signal.find_peaks(novelty, distance=3, prominence=.22, height=.42)
    accents = [[phrases[index][0], round(float(min(1, novelty[index])), 3)]
               for index in accent_indices]

    return {
        'version': 2,
        'title': '你就说旦口不旦口',
        'lyricist': '范辰健', 'composer': '范辰健',
        'singers': ['范辰健', '刘孜忆', '殷铭', '苏关月', '梁悦凡', '管惠文', '车雨蒙', '曲奕霖'],
        'duration': round(duration, 3),
        'bpm': round(bpm, 2), 'estimatedBpm': round(estimated, 2),
        'beatOffset': round(float(phase), 3),
        'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
        'analysis': {
            'method': 'harmonic-suppressed band spectral flux; adaptive dynamic-programming beat tracking; sample-domain attack refinement; RMS, spectral centroid and four-beat acoustic contrast',
            'sampleRate': sample_rate, 'hop': hop, 'window': window,
            'stepSeconds': .25,
            'columns': ['timeSeconds', 'energy', 'brightness', 'bass', 'body', 'air'],
            'hitColumns': ['timeSeconds', 'strength', 'kickEstimate', 'snareEstimate', 'air'],
            'phraseColumns': ['timeSeconds', 'endSeconds', 'energy', 'brightness', 'contrast'],
            'accentColumns': ['timeSeconds', 'strength'],
            'hitMethod': 'independent measured spectral-flux peaks, at least 80ms apart; band estimates are not source-separated drums',
            'timing': 'centred STFT, then local sample-domain RMS-rise peak within -15/+45ms; no half-window delay added',
            'phraseMethod': 'groups of four adaptive beats; no lyric timestamps or exact downbeat claims',
            'notice': '鼓点与音色来自这份录音的实测瞬态和频段；色彩编排是声学特征映射，不宣称逐字歌词识别。MV 剪辑起点和现场音响延迟请彩排校准。',
        },
        'beats': beats, 'hits': hits, 'cues': cues, 'phrases': phrases, 'accents': accents,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path, nargs='?', default=Path('services/vote/static/assets/finale-cues.json'))
    parser.add_argument('--bpm', type=float)
    args = parser.parse_args()
    if args.bpm is not None and not 40 <= args.bpm <= 240:
        parser.error('--bpm must be between 40 and 240')
    result = analyze(args.source, args.bpm)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')) + '\n', encoding='utf-8')
    print(json.dumps({key: result[key] for key in ['duration', 'bpm', 'estimatedBpm', 'beatOffset', 'sourceSha256']}, ensure_ascii=False))
    print(f'{len(result["beats"])} beats, {len(result["hits"])} transients, '
          f'{len(result["phrases"])} phrases, {len(result["cues"])} cues, '
          f'{args.output.stat().st_size} bytes')


if __name__ == '__main__':
    main()
