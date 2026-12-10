#!/usr/bin/env python3
"""Build small deterministic finale cues; never copy the source audio into the site.

Usage: python scripts/vote/analyze_audio.py /path/to/song.mp3 [output.json]
Offline dependencies: ffmpeg, Python 3, numpy, scipy. Production needs none of these.
Energy / spectral brightness are acoustic proxies for visual intensity, not semantic
emotion recognition. --bpm can override a tempo estimate after rehearsal.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import subprocess
from pathlib import Path

import numpy as np
from scipy import signal


def analyze(source: Path, bpm_override: float | None = None) -> dict:
    sample_rate = 11025
    audio = subprocess.run(
        ['ffmpeg', '-v', 'error', '-i', str(source), '-f', 'f32le', '-ac', '1',
         '-ar', str(sample_rate), 'pipe:1'], check=True, stdout=subprocess.PIPE,
    ).stdout
    samples = np.frombuffer(audio, dtype='<f4').astype(np.float64)
    hop, window = 256, 1024
    frequencies, times, spectrum = signal.stft(
        samples, fs=sample_rate, nperseg=window, noverlap=window-hop,
        boundary=None, padded=False,
    )
    magnitude = np.abs(spectrum)
    rms = np.sqrt(np.mean(magnitude ** 2, axis=0))
    # Log-compressed positive spectral flux tolerates sustained loud passages.
    log_power = np.log1p(magnitude * 100)
    flux = np.maximum(0, np.diff(log_power, axis=1)).sum(axis=0)
    flux = np.r_[0, flux]
    local_average = signal.convolve(flux, np.ones(43)/43, mode='same')
    onset = np.maximum(0, flux - local_average * .7)
    onset = onset / (np.std(onset) + 1e-12)
    frame_rate = sample_rate / hop
    ac = signal.correlate(onset, onset, mode='full', method='fft')[len(onset)-1:]
    candidates = []
    for tempo in np.arange(70, 181, .05):
        lag = frame_rate * 60 / tempo
        score = 0
        for harmonic, weight in [(1, 1), (2, .5), (3, .25), (4, .15)]:
            at = lag * harmonic
            score += np.interp(at, np.arange(len(ac)), ac) * weight
        candidates.append((score, float(tempo)))
    estimated = max(candidates)[1]
    bpm = float(bpm_override) if bpm_override is not None else estimated
    period = 60 / bpm
    # Fit the beat phase against all onsets. Then snap each predicted beat within
    # a small tolerance to a strong local onset, keeping a monotone beat clock.
    phase_options = np.arange(0, period, 1 / frame_rate / 4)
    phase = max(phase_options, key=lambda offset: np.interp(
        np.arange(offset, times[-1], period), times, onset).sum())
    # Dynamic programming follows local onsets instead of letting a fixed BPM
    # drift through a live or generated performance. The log interval penalty
    # discourages jumping to half/double time while allowing expressive tempo.
    pulse = signal.convolve(onset, signal.windows.gaussian(7, 1), mode='same')
    pulse /= np.std(pulse) + 1e-12
    expected = period * frame_rate
    minimum, maximum = max(1, int(expected*.6)), int(expected*1.6)+1
    cumulative = np.zeros(len(pulse))
    previous = np.full(len(pulse), -1, dtype=int)
    for i in range(len(pulse)):
        lags = np.arange(minimum, min(maximum, i+1))
        if len(lags):
            candidates = cumulative[i-lags] - 35*np.log(lags/expected)**2
            best = int(np.argmax(candidates))
            if candidates[best] > 0:
                previous[i] = i-lags[best]
                cumulative[i] = candidates[best]
        cumulative[i] += pulse[i]
    last_region = max(0, len(pulse)-int(frame_rate*2))
    cursor = last_region + int(np.argmax(cumulative[last_region:]))
    beats = []
    while cursor >= 0:
        beats.append(round(float(times[cursor]), 3))
        cursor = previous[cursor]
    beats.reverse()
    low, high = np.percentile(rms, [7, 96])
    energy = np.clip((rms-low)/(high-low+1e-12), 0, 1)
    brightness = (magnitude * frequencies[:, None]).sum(axis=0)/(magnitude.sum(axis=0)+1e-12)
    b_low, b_high = np.percentile(brightness, [10, 90])
    brightness = np.clip((brightness-b_low)/(b_high-b_low+1e-12), 0, 1)
    # Half-second samples: under 15KB for this 3-minute song; interpolation is local.
    cues = []
    for at in np.arange(0, len(samples)/sample_rate + .5, .5):
        selection = np.abs(times-at) < .7
        if np.any(selection):
            e = float(np.mean(energy[selection])); b = float(np.mean(brightness[selection]))
        else:
            e = b = 0
        cues.append([round(float(at), 2), round(e, 3), round(b, 3)])
    return {
        'version': 1,
        'title': '你就说旦口不旦口',
        'lyricist': '范辰健', 'composer': '范辰健',
        'singers': ['范辰健','刘孜忆','殷铭','苏关月','梁悦凡','管惠文','车雨蒙','曲奕霖'],
        'duration': round(len(samples)/sample_rate, 3),
        'bpm': round(bpm, 2), 'estimatedBpm': round(estimated, 2),
        'beatOffset': round(float(phase), 3),
        'sourceSha256': hashlib.sha256(source.read_bytes()).hexdigest(),
        'analysis': {
            'method': 'mono spectral-flux autocorrelation + adaptive dynamic-programming beat tracking; RMS energy and spectral centroid',
            'sampleRate': sample_rate, 'hop': hop, 'window': window,
            'stepSeconds': .5,
            'columns': ['timeSeconds','energy','brightness'],
            'notice': '自动色调与流速由声学特征映射；情绪语义与 MV 剪辑起点需彩排确认，可手动改 BPM 和同步偏移。',
        },
        'beats': beats, 'cues': cues,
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
    args.output.write_text(json.dumps(result, ensure_ascii=False, separators=(',',':'))+'\n', encoding='utf-8')
    print(json.dumps({key:result[key] for key in ['duration','bpm','estimatedBpm','beatOffset','sourceSha256']}, ensure_ascii=False))
    print(f'{len(result["beats"])} beats, {len(result["cues"])} cues, {args.output.stat().st_size} bytes')


if __name__ == '__main__':
    main()
