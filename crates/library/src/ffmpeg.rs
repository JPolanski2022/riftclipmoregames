//! Thin wrapper around the `ffmpeg` executable for the file operations the
//! library needs. They copy the picture without re-encoding; only thumbnails,
//! shrunk copies and a moved sound track are encoded again.

use crate::{Error, Result};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

#[derive(Debug, Clone)]
pub struct Ffmpeg {
    exe: PathBuf,
}

fn secs(t: f64) -> OsString {
    format!("{:.3}", t.max(0.0)).into()
}

/// Arguments to turn a fragmented recording into a normal, instantly seekable MP4.
pub fn remux_args(src: &Path, dst: &Path) -> Vec<OsString> {
    vec![
        "-y".into(), "-v".into(), "error".into(),
        "-i".into(), src.into(),
        // Every track: with Discord or the microphone recorded there are several sounds.
        "-map".into(), "0".into(),
        "-c".into(), "copy".into(),
        "-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(),
        dst.into(),
    ]
}

/// Arguments to make the web copy of a clip: 720p at 60 fps, about 4 Mbps,
/// H.264 and AAC, able to start playing before it has fully loaded. `encoder`
/// is "h264_nvenc" (the graphics card, when there is one) or "libx264".
pub fn web_copy_args(src: &Path, dst: &Path, encoder: &str) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec![
        "-y".into(), "-v".into(), "error".into(),
        "-i".into(), src.into(),
        // The clip's sound is its first audio track; the sources' tracks stay home.
        "-map".into(), "0:v:0".into(), "-map".into(), "0:a:0?".into(),
        "-vf".into(), "scale=-2:720:flags=lanczos,fps=60".into(),
        "-c:v".into(), encoder.into(),
    ];
    if encoder == "h264_nvenc" {
        a.extend(["-preset", "p5", "-rc", "vbr"].map(OsString::from));
    } else {
        a.extend(["-preset", "medium"].map(OsString::from));
    }
    a.extend(
        ["-profile:v", "high", "-pix_fmt", "yuv420p", "-b:v", "4M", "-maxrate", "5M", "-bufsize", "8M", "-g", "120", "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart"]
            .map(OsString::from),
    );
    a.push(dst.into());
    a
}

/// Arguments to list the keyframes of `src` between `from` and `to` seconds
/// (only keyframes are decoded, so this is quick). `showinfo` prints each
/// one's time on stderr; see [`parse_keyframes`].
pub fn keyframes_args(src: &Path, from: f64, to: f64) -> Vec<OsString> {
    vec![
        "-v".into(), "info".into(),
        "-copyts".into(),
        "-skip_frame".into(), "nokey".into(),
        "-ss".into(), secs(from.max(0.0)),
        "-to".into(), secs(to),
        "-i".into(), src.into(),
        "-an".into(), "-map".into(), "0:v:0".into(),
        "-vf".into(), "showinfo".into(),
        "-f".into(), "null".into(), "-".into(),
    ]
}

/// Keyframe times from the `showinfo` lines `keyframes_args` makes ffmpeg print.
pub fn parse_keyframes(stderr: &str) -> Vec<f64> {
    stderr
        .lines()
        .filter(|l| l.contains("Parsed_showinfo"))
        .filter_map(|l| l.split("pts_time:").nth(1))
        .filter_map(|rest| rest.split_whitespace().next()?.parse::<f64>().ok())
        .collect()
}

/// Arguments to cut `[start, end]` seconds out of `src` without re-encoding.
/// The cut starts on the keyframe at or before `start`.
pub fn cut_args(src: &Path, start: f64, end: f64, dst: &Path) -> Vec<OsString> {
    vec![
        "-y".into(), "-v".into(), "error".into(),
        "-ss".into(), secs(start),
        "-i".into(), src.into(),
        "-t".into(), secs(end - start),
        // The picture and every sound: with Discord or the microphone
        // recorded, the sources' own tracks come along so the clip's sound
        // can be changed later without the full recording.
        "-map".into(), "0:v:0".into(), "-map".into(), "0:a?".into(),
        "-c".into(), "copy".into(),
        "-avoid_negative_ts".into(), "make_zero".into(),
        "-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(),
        dst.into(),
    ]
}

/// Arguments to cut `[start, end]` out of `src` like [`cut_args`], with the
/// sound made from other audio tracks than the first: `mix` lists (audio
/// track index, volume). The picture is copied; only the sound is encoded.
/// The tracks are added with `amerge` and `pan` (exact sums, on any ffmpeg).
pub fn cut_mix_args(src: &Path, start: f64, end: f64, dst: &Path, mix: &[(usize, f32)], keep: &[usize]) -> Vec<OsString> {
    let inputs: String = mix.iter().map(|(t, _)| format!("[0:a:{t}]")).collect();
    let (left, right): (Vec<String>, Vec<String>) = mix
        .iter()
        .enumerate()
        .map(|(i, (_, v))| (format!("{v:.2}*c{}", 2 * i), format!("{v:.2}*c{}", 2 * i + 1)))
        .unzip();
    let merge = if mix.len() > 1 { format!("amerge=inputs={},", mix.len()) } else { String::new() };
    let graph = format!("{inputs}{merge}pan=stereo|c0={}|c1={}[aout]", left.join("+"), right.join("+"));
    let mut a: Vec<OsString> = vec!["-y".into(), "-v".into(), "error".into()];
    if start > 0.0 {
        a.extend(["-ss".into(), secs(start)]);
    }
    a.extend(["-i".into(), src.into()]);
    if end > start {
        a.extend(["-t".into(), secs(end - start)]);
    }
    a.extend(["-filter_complex".into(), graph.into(), "-map".into(), "0:v:0".into(), "-map".into(), "[aout]".into()]);
    for t in keep {
        a.extend(["-map".into(), format!("0:a:{t}").into()]);
    }
    a.extend(
        ["-c:v", "copy", "-c:a", "copy", "-c:a:0", "aac", "-b:a:0", "192k", "-avoid_negative_ts", "make_zero", "-disposition:a", "0", "-disposition:a:0", "default", "-movflags", "+faststart"].map(OsString::from),
    );
    a.push(dst.into());
    a
}

/// Arguments to copy `src` with only these audio tracks (by index), in this
/// order; nothing is encoded.
pub fn keep_tracks_args(src: &Path, dst: &Path, keep: &[usize]) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec!["-y".into(), "-v".into(), "error".into(), "-i".into(), src.into(), "-map".into(), "0:v:0".into()];
    for t in keep {
        a.extend(["-map".into(), format!("0:a:{t}").into()]);
    }
    a.extend(["-c", "copy", "-disposition:a", "0", "-disposition:a:0", "default", "-movflags", "+faststart"].map(OsString::from));
    a.push(dst.into());
    a
}

/// Arguments to copy `src` to `dst` (made seekable) with the sound moved
/// `audio_earlier_ms` earlier relative to the picture (negative: later).
///
/// The move is made in the sound itself: its start is cut off (earlier) or
/// silence is put before it (later), and only the sound is encoded again; the
/// picture is copied as it is. (Moving a whole track only adds an edit list
/// to the file, which many players, Riftclip's own and Discord's among them,
/// do not follow: the sound then stays where it was.)
///
/// `starts` is when the picture and the sound begin in `src` (seconds; see
/// [`track_starts`]): a file moved the old way begins one of them late, and
/// that is undone here, so it counts in the move.
pub fn sync_args(src: &Path, dst: &Path, audio_earlier_ms: f64, starts: (f64, f64)) -> Vec<OsString> {
    let (video_start, audio_start) = starts;
    // How much earlier the sound must end up than it is in the data.
    let earlier = audio_earlier_ms / 1000.0 + (video_start - audio_start);
    let filter = if earlier >= 0.0005 {
        Some(format!("atrim=start={earlier:.3},asetpts=PTS-STARTPTS"))
    } else if earlier <= -0.0005 {
        Some(format!("adelay={:.0}:all=1,asetpts=PTS-STARTPTS", -earlier * 1000.0))
    } else {
        None
    };
    let mut a: Vec<OsString> = vec![
        "-y".into(), "-v".into(), "error".into(),
        "-itsoffset".into(), format!("{:.3}", -video_start).into(), "-i".into(), src.into(),
        "-itsoffset".into(), format!("{:.3}", -audio_start).into(), "-i".into(), src.into(),
        "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into(),
        "-c:v".into(), "copy".into(),
    ];
    match filter {
        // Nothing to move: both tracks just start together at 0, as recorded.
        None => a.extend(["-c:a".into(), "copy".into()]),
        Some(f) => a.extend(["-af".into(), f.into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]),
    }
    a.extend(["-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(), dst.into()]);
    a
}

/// How long the picture and the sound last in an MP4 file (seconds), from
/// each track's header; None when the file cannot be read.
pub fn track_durations(file: &Path) -> Option<(f64, f64)> {
    let moov = read_moov(file)?;
    let (mut video, mut audio) = (None, None);
    for (kind, r) in mp4_boxes(&moov) {
        if &kind != b"trak" {
            continue;
        }
        let trak = &moov[r];
        let Some(mdia) = mp4_find(trak, b"mdia").map(|r| &trak[r]) else { continue };
        let Some(hdlr) = mp4_find(mdia, b"hdlr").map(|r| &mdia[r]) else { continue };
        let Some(mdhd) = mp4_find(mdia, b"mdhd").map(|r| &mdia[r]) else { continue };
        let (scale, dur) = if mdhd.first() == Some(&1) {
            (u32::from_be_bytes(mdhd.get(20..24)?.try_into().ok()?) as f64, u64::from_be_bytes(mdhd.get(24..32)?.try_into().ok()?) as f64)
        } else {
            (u32::from_be_bytes(mdhd.get(12..16)?.try_into().ok()?) as f64, u32::from_be_bytes(mdhd.get(16..20)?.try_into().ok()?) as f64)
        };
        if scale <= 0.0 {
            continue;
        }
        match hdlr.get(8..12)? {
            b"vide" if video.is_none() => video = Some(dur / scale),
            b"soun" if audio.is_none() => audio = Some(dur / scale),
            _ => {}
        }
    }
    Some((video?, audio?))
}

/// Arguments to copy `src` to `dst` with the picture's timing stretched by
/// `scale` (frames kept, only their times change) and the sound moved
/// `audio_earlier` seconds earlier (cut from its start, encoded again).
pub fn drift_args(src: &Path, dst: &Path, scale: f64, audio_earlier: f64) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec![
        "-y".into(), "-v".into(), "error".into(),
        "-itsscale".into(), format!("{scale:.6}").into(), "-i".into(), src.into(),
        "-i".into(), src.into(),
        "-map".into(), "0:v:0".into(), "-map".into(), "1:a?".into(),
        "-c:v".into(), "copy".into(),
    ];
    if audio_earlier >= 0.0005 {
        a.extend(["-af".into(), format!("atrim=start={audio_earlier:.3},asetpts=PTS-STARTPTS").into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
    } else if audio_earlier <= -0.0005 {
        a.extend(["-af".into(), format!("adelay={:.0}:all=1,asetpts=PTS-STARTPTS", -audio_earlier * 1000.0).into(), "-c:a".into(), "aac".into(), "-b:a".into(), "192k".into()]);
    } else {
        a.extend(["-c:a".into(), "copy".into()]);
    }
    a.extend(["-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(), dst.into()]);
    a
}

/// When the picture and the sound begin in an MP4 file (seconds), from the
/// empty edits at the start of each track; (0, 0) when it has none or cannot
/// be read.
pub fn track_starts(file: &Path) -> (f64, f64) {
    read_track_starts(file).unwrap_or((0.0, 0.0))
}

fn read_moov(file: &Path) -> Option<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(file).ok()?;
    let len = f.metadata().ok()?.len();
    // Find the movie box among the top-level boxes (skipping the media data).
    let mut at = 0u64;
    loop {
        if at + 8 > len {
            return None;
        }
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut head = [0u8; 16];
        f.read_exact(&mut head[..8]).ok()?;
        let mut size = u32::from_be_bytes(head[..4].try_into().ok()?) as u64;
        let mut header = 8;
        if size == 1 {
            f.read_exact(&mut head[8..16]).ok()?;
            size = u64::from_be_bytes(head[8..16].try_into().ok()?);
            header = 16;
        } else if size == 0 {
            size = len - at;
        }
        if size < header {
            return None;
        }
        if &head[4..8] == b"moov" {
            if size > 256 * 1024 * 1024 {
                return None;
            }
            let mut body = vec![0u8; (size - header) as usize];
            f.read_exact(&mut body).ok()?;
            return Some(body);
        }
        at += size;
    }
}

fn mp4_boxes(data: &[u8]) -> Vec<([u8; 4], std::ops::Range<usize>)> {
    let mut out = Vec::new();
    let mut i = 0;
    while i + 8 <= data.len() {
        let size = u32::from_be_bytes(data[i..i + 4].try_into().unwrap()) as usize;
        let kind: [u8; 4] = data[i + 4..i + 8].try_into().unwrap();
        let (size, header) = if size == 1 && i + 16 <= data.len() {
            (u64::from_be_bytes(data[i + 8..i + 16].try_into().unwrap()) as usize, 16)
        } else if size == 0 {
            (data.len() - i, 8)
        } else {
            (size, 8)
        };
        if size < header || i + size > data.len() {
            break;
        }
        out.push((kind, i + header..i + size));
        i += size;
    }
    out
}

fn mp4_find(data: &[u8], kind: &[u8; 4]) -> Option<std::ops::Range<usize>> {
    mp4_boxes(data).into_iter().find(|(k, _)| k == kind).map(|(_, r)| r)
}

fn read_track_starts(file: &Path) -> Option<(f64, f64)> {
    let moov = read_moov(file)?;
    let boxes = mp4_boxes;
    let find = mp4_find;
    let mvhd = &moov[find(&moov, b"mvhd")?];
    let timescale = if mvhd.first() == Some(&1) { u32::from_be_bytes(mvhd.get(20..24)?.try_into().ok()?) } else { u32::from_be_bytes(mvhd.get(12..16)?.try_into().ok()?) };
    if timescale == 0 {
        return None;
    }
    let (mut video, mut audio) = (0.0, 0.0);
    for (kind, r) in boxes(&moov) {
        if &kind != b"trak" {
            continue;
        }
        let trak = &moov[r];
        let Some(mdia) = find(trak, b"mdia").map(|r| &trak[r]) else { continue };
        let Some(hdlr) = find(mdia, b"hdlr").map(|r| &mdia[r]) else { continue };
        let handler = hdlr.get(8..12).unwrap_or_default();
        // Leading empty edits (media time -1) delay the track.
        let mut start = 0u64;
        if let Some(elst) = find(trak, b"edts").map(|r| &trak[r]).and_then(|edts| find(edts, b"elst").map(|r| &edts[r])) {
            let v1 = elst.first() == Some(&1);
            let n = elst.get(4..8).map(|b| u32::from_be_bytes(b.try_into().unwrap())).unwrap_or(0) as usize;
            let step = if v1 { 20 } else { 12 };
            for k in 0..n.min(64) {
                let o = 8 + k * step;
                let Some(e) = elst.get(o..o + step) else { break };
                let (dur, media_time) = if v1 {
                    (u64::from_be_bytes(e[..8].try_into().unwrap()), i64::from_be_bytes(e[8..16].try_into().unwrap()))
                } else {
                    (u32::from_be_bytes(e[..4].try_into().unwrap()) as u64, i32::from_be_bytes(e[4..8].try_into().unwrap()) as i64)
                };
                if media_time != -1 {
                    break;
                }
                start += dur;
            }
        }
        let secs = start as f64 / timescale as f64;
        match handler {
            b"vide" => video = secs,
            b"soun" => audio = secs,
            _ => {}
        }
    }
    Some((video, audio))
}

/// Arguments to join recordings end to end without re-encoding. `list` is a
/// concat list file naming the parts (see [`concat_list`]).
/// Re-encode `length` seconds from `start` of `src` small enough to share:
/// H.264 at `video_kbps`, at most `height` pixels tall, AAC sound at 96 kbps.
pub fn shrink_args(src: &Path, start: f64, length: f64, dst: &Path, video_kbps: u32, height: u32) -> Vec<OsString> {
    let mut a: Vec<OsString> = vec!["-y".into(), "-ss".into(), format!("{start:.3}").into(), "-i".into(), src.into(), "-t".into(), format!("{length:.3}").into()];
    for s in [
        "-c:v".to_string(),
        "libx264".into(),
        "-preset".into(),
        "veryfast".into(),
        "-b:v".into(),
        format!("{video_kbps}k"),
        "-maxrate".into(),
        format!("{video_kbps}k"),
        "-bufsize".into(),
        format!("{}k", video_kbps * 2),
        "-vf".into(),
        format!("scale=-2:'min({height},ih)'"),
        "-pix_fmt".into(),
        "yuv420p".into(),
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "96k".into(),
        "-movflags".into(),
        "+faststart".into(),
    ] {
        a.push(s.into());
    }
    a.push(dst.into());
    a
}

pub fn concat_args(list: &Path, dst: &Path) -> Vec<OsString> {
    vec![
        "-y".into(), "-v".into(), "error".into(),
        "-f".into(), "concat".into(), "-safe".into(), "0".into(),
        "-i".into(), list.into(),
        "-map".into(), "0".into(),
        "-c".into(), "copy".into(),
        "-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(),
        dst.into(),
    ]
}

/// Contents of an ffmpeg concat list for `parts`.
pub fn concat_list(parts: &[&Path]) -> String {
    parts
        .iter()
        .map(|p| format!("file '{}'\n", p.to_string_lossy().replace('\\', "/").replace('\'', "'\\''")))
        .collect()
}

/// Arguments to save one frame at `at` seconds as a small JPEG (clip cards).
pub fn thumbnail_args(src: &Path, at: f64, dst: &Path) -> Vec<OsString> {
    vec![
        "-y".into(), "-v".into(), "error".into(),
        "-ss".into(), secs(at),
        "-i".into(), src.into(),
        "-frames:v".into(), "1".into(),
        "-vf".into(), "scale=480:-2".into(),
        "-q:v".into(), "4".into(),
        dst.into(),
    ]
}

/// Arguments to save one frame at `at` seconds as a full-resolution JPEG
/// (the match picture shown in the player before it plays).
pub fn poster_args(src: &Path, at: f64, dst: &Path) -> Vec<OsString> {
    vec![
        "-y".into(), "-v".into(), "error".into(),
        "-ss".into(), secs(at),
        "-i".into(), src.into(),
        "-frames:v".into(), "1".into(),
        "-q:v".into(), "2".into(),
        dst.into(),
    ]
}

/// Arguments to write one full-resolution frame at `at` seconds to stdout as
/// an uncompressed-ish PNG (quick to make and to read back).
pub fn frame_args(src: &Path, at: f64) -> Vec<OsString> {
    vec![
        "-v".into(), "error".into(),
        "-ss".into(), secs(at),
        "-i".into(), src.into(),
        "-frames:v".into(), "1".into(),
        "-an".into(),
        "-c:v".into(), "png".into(), "-compression_level".into(), "1".into(),
        "-f".into(), "image2pipe".into(), "-".into(),
    ]
}

/// Length of an MP4 file in seconds, read from its movie header (no ffmpeg
/// needed). `None` if the file has none (e.g. a fragmented one still being
/// written) or is not an MP4.
pub fn mp4_duration(path: &Path) -> Option<f64> {
    use std::io::{Read, Seek, SeekFrom};
    let mut f = std::fs::File::open(path).ok()?;
    let len = f.metadata().ok()?.len();
    // Box header: size, type; size 1 means a 64-bit size follows.
    let header = |f: &mut std::fs::File, at: u64| -> Option<(u64, [u8; 4], u64)> {
        f.seek(SeekFrom::Start(at)).ok()?;
        let mut h = [0u8; 8];
        f.read_exact(&mut h).ok()?;
        let size = u32::from_be_bytes([h[0], h[1], h[2], h[3]]) as u64;
        let kind = [h[4], h[5], h[6], h[7]];
        if size == 1 {
            let mut big = [0u8; 8];
            f.read_exact(&mut big).ok()?;
            Some((u64::from_be_bytes(big), kind, 16))
        } else if size == 0 {
            Some((len - at, kind, 8))
        } else {
            Some((size, kind, 8))
        }
    };
    // Top level: find moov; inside it: mvhd.
    let mut at = 0;
    let (moov_at, moov_end) = loop {
        let (size, kind, head) = header(&mut f, at)?;
        if size < head {
            return None;
        }
        if &kind == b"moov" {
            break (at + head, at + size);
        }
        at += size;
        if at >= len {
            return None;
        }
    };
    let mut at = moov_at;
    while at < moov_end {
        let (size, kind, head) = header(&mut f, at)?;
        if size < head {
            return None;
        }
        if &kind == b"mvhd" {
            f.seek(SeekFrom::Start(at + head)).ok()?;
            let mut body = [0u8; 32];
            f.read_exact(&mut body).ok()?;
            let (scale, duration) = if body[0] == 1 {
                (u32::from_be_bytes(body[20..24].try_into().ok()?) as f64, u64::from_be_bytes(body[24..32].try_into().ok()?) as f64)
            } else {
                (u32::from_be_bytes(body[12..16].try_into().ok()?) as f64, u32::from_be_bytes(body[16..20].try_into().ok()?) as f64)
            };
            return (scale > 0.0 && duration > 0.0).then(|| duration / scale);
        }
        at += size;
    }
    None
}

/// Width of a JPEG image in pixels, read from its frame header.
pub fn jpeg_width(path: &Path) -> Option<u32> {
    let data = std::fs::read(path).ok()?;
    if data.get(..2)? != [0xFF, 0xD8] {
        return None;
    }
    let mut i = 2;
    while i + 4 <= data.len() {
        if data[i] != 0xFF {
            return None;
        }
        let marker = data[i + 1];
        if marker == 0xFF {
            i += 1;
            continue;
        }
        let len = u16::from_be_bytes([data[i + 2], data[i + 3]]) as usize;
        // Start-of-frame markers (C0..CF except C4, C8, CC) hold the size.
        if (0xC0..=0xCF).contains(&marker) && ![0xC4, 0xC8, 0xCC].contains(&marker) {
            let w = data.get(i + 7..i + 9)?;
            return Some(u16::from_be_bytes([w[0], w[1]]) as u32);
        }
        i += 2 + len;
    }
    None
}

impl Ffmpeg {
    pub fn new(exe: impl Into<PathBuf>) -> Self {
        Ffmpeg { exe: exe.into() }
    }

    /// Use `configured` if given, else an `ffmpeg` next to the running
    /// program, else whatever `ffmpeg` is on PATH.
    /// Copy one audio track (0 = the first) of a video into an audio-only
    /// file, without re-encoding, for listening to a single sound.
    pub fn extract_audio_track(&self, src: &Path, index: usize, dst: &Path) -> Result<()> {
        let tmp = dst.with_extension("part.m4a");
        let args: Vec<OsString> = vec![
            "-y".into(), "-v".into(), "error".into(), "-i".into(), src.into(),
            "-map".into(), format!("0:a:{index}").into(), "-vn".into(), "-c".into(), "copy".into(),
            "-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(), tmp.clone().into(),
        ];
        self.run(args)?;
        std::fs::rename(&tmp, dst)?;
        Ok(())
    }

    pub fn locate(configured: Option<&Path>) -> Self {
        if let Some(p) = configured {
            return Ffmpeg::new(p);
        }
        let name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        if let Some(beside) = std::env::current_exe().ok().and_then(|e| e.parent().map(|d| d.join(name))) {
            if beside.is_file() {
                return Ffmpeg::new(beside);
            }
        }
        Ffmpeg::new(name)
    }

    /// Whether the executable can be started at all.
    pub fn is_available(&self) -> bool {
        self.command().arg("-version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
    }

    fn command(&self) -> Command {
        let mut cmd = Command::new(&self.exe);
        cmd.stdin(Stdio::null());
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW: no console flash
        }
        cmd
    }

    /// Like `run`, reporting how far through `length` seconds of media
    /// ffmpeg is (0 to 1) as it works.
    fn run_with_progress(&self, args: Vec<OsString>, length: f64, progress: &mut dyn FnMut(f64)) -> Result<()> {
        use std::io::{BufRead, Read};
        let mut child = self
            .command()
            .args(["-progress", "pipe:1", "-nostats"])
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| Error::Ffmpeg(format!("could not start {}: {e}", self.exe.display())))?;
        // Read errors on their own thread so a full pipe never blocks ffmpeg.
        let mut stderr = child.stderr.take();
        let errors = std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(e) = stderr.as_mut() {
                let _ = e.read_to_string(&mut text);
            }
            text
        });
        if let Some(out) = child.stdout.take() {
            for line in std::io::BufReader::new(out).lines().map_while(|l| l.ok()) {
                if let Some(us) = line.strip_prefix("out_time_us=").and_then(|v| v.trim().parse::<f64>().ok()) {
                    if length > 0.0 {
                        progress((us / 1e6 / length).clamp(0.0, 1.0));
                    }
                }
            }
        }
        let status = child.wait().map_err(|e| Error::Ffmpeg(e.to_string()))?;
        let errors = errors.join().unwrap_or_default();
        if status.success() {
            progress(1.0);
            Ok(())
        } else {
            Err(Error::Ffmpeg(errors.trim().to_string()))
        }
    }

    fn run(&self, args: Vec<OsString>) -> Result<()> {
        let out = self
            .command()
            .args(args)
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| Error::Ffmpeg(format!("could not start {}: {e}", self.exe.display())))?;
        if out.status.success() {
            Ok(())
        } else {
            Err(Error::Ffmpeg(String::from_utf8_lossy(&out.stderr).trim().to_string()))
        }
    }

    /// Finalize a recording; with `audio_earlier_ms` not zero, also move its
    /// sound (see [`sync_args`]).
    pub fn remux_synced(&self, src: &Path, dst: &Path, audio_earlier_ms: f64) -> Result<()> {
        if audio_earlier_ms.abs() < 0.5 {
            self.remux(src, dst)
        } else {
            self.run(sync_args(src, dst, audio_earlier_ms, track_starts(src)))
        }
    }

    /// Move the sound of `file` in place (through a temporary file beside it).
    pub fn shift_audio(&self, file: &Path, audio_earlier_ms: f64) -> Result<()> {
        self.shift_audio_with_progress(file, audio_earlier_ms, 0.0, &mut |_| {})
    }

    /// [`Ffmpeg::shift_audio`], reporting progress through `length` seconds.
    pub fn shift_audio_with_progress(&self, file: &Path, audio_earlier_ms: f64, length: f64, progress: &mut dyn FnMut(f64)) -> Result<()> {
        let tmp = file.with_extension("sync.mp4");
        if let Err(e) = self.run_with_progress(sync_args(file, &tmp, audio_earlier_ms, track_starts(file)), length, progress) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        std::fs::rename(&tmp, file).map_err(|e| {
            let _ = std::fs::remove_file(&tmp);
            Error::Ffmpeg(format!("could not replace {} (is it open somewhere?): {e}", file.display()))
        })
    }

    /// Undo drift in `file`: when its picture is shorter than its sound (the
    /// old recorder's frames each lasted a fixed 1/60 s, so skipped and
    /// dropped frames made the picture run fast), stretch the picture to the
    /// sound's length (`scale`, see [`track_durations`]), and move the sound
    /// `audio_earlier` seconds earlier (for a clip cut late in such a game).
    pub fn fix_drift(&self, file: &Path, scale: f64, audio_earlier: f64) -> Result<()> {
        let tmp = file.with_extension("drift.mp4");
        if let Err(e) = self.run(drift_args(file, &tmp, scale, audio_earlier)) {
            let _ = std::fs::remove_file(&tmp);
            return Err(e);
        }
        // The player may let go of the file a moment late: try for a few seconds.
        let mut tries = 0;
        loop {
            match std::fs::rename(&tmp, file) {
                Ok(()) => return Ok(()),
                Err(_) if tries < 10 => {
                    tries += 1;
                    std::thread::sleep(std::time::Duration::from_millis(500));
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&tmp);
                    return Err(Error::Ffmpeg(format!("could not replace {} (is it open in another app?): {e}", file.display())));
                }
            }
        }
    }

    /// Take out a sound move made the old way (an edit list starting one
    /// track late, which players follow or not): the file then plays as
    /// recorded everywhere. Returns whether there was one.
    pub fn undo_old_sync(&self, file: &Path) -> Result<bool> {
        let (video, audio) = track_starts(file);
        if video.abs() < 0.0005 && audio.abs() < 0.0005 {
            return Ok(false);
        }
        self.shift_audio(file, -(video - audio) * 1000.0)?;
        Ok(true)
    }

    pub fn remux(&self, src: &Path, dst: &Path) -> Result<()> {
        self.run(remux_args(src, dst))
    }

    /// Join `parts` end to end into `dst`.
    pub fn concat(&self, parts: &[&Path], dst: &Path) -> Result<()> {
        let list = dst.with_extension("parts.txt");
        std::fs::write(&list, concat_list(parts)).map_err(|e| Error::Ffmpeg(format!("could not write {}: {e}", list.display())))?;
        let result = self.run(concat_args(&list, dst));
        let _ = std::fs::remove_file(&list);
        result
    }

    /// Cut `[start, end]` out of `src` without re-encoding. Returns where the
    /// clip really starts: the keyframe at or before `start`.
    ///
    /// The video of a copied cut can only start on a keyframe, but newer
    /// ffmpeg versions start the sound exactly at the time asked for and then
    /// line both up at zero, so the sound ran ahead of the picture by up to a
    /// keyframe interval (a second). Cutting from the keyframe itself starts
    /// both tracks at the same moment on any version.
    pub fn cut(&self, src: &Path, start: f64, end: f64, dst: &Path) -> Result<f64> {
        if end <= start {
            return Err(Error::Ffmpeg("clip end must be after its start".into()));
        }
        let from = self.keyframe_at_or_before(src, start).unwrap_or(start);
        // Just after the keyframe, so rounding can never land the seek on the
        // keyframe before it.
        self.run(cut_args(src, from + 0.002, end, dst))?;
        Ok(from)
    }

    /// [`Ffmpeg::cut`] with the sound mixed from other audio tracks (see
    /// [`cut_mix_args`]); `None` keeps the tracks as they are. `keep`: the
    /// source tracks to carry along after the mixed one.
    pub fn cut_with_audio(&self, src: &Path, start: f64, end: f64, dst: &Path, mix: Option<&[(usize, f32)]>, keep: &[usize]) -> Result<f64> {
        let Some(mix) = mix.filter(|m| !m.is_empty()) else { return self.cut(src, start, end, dst) };
        if end <= start {
            return Err(Error::Ffmpeg("clip end must be after its start".into()));
        }
        let from = self.keyframe_at_or_before(src, start).unwrap_or(start);
        self.run(cut_mix_args(src, from + 0.002, end, dst, mix, keep))?;
        Ok(from)
    }

    /// Make a whole file's sound again from its own tracks: the mixed track
    /// first, then the `keep` tracks copied (see [`cut_mix_args`]).
    pub fn remix(&self, src: &Path, dst: &Path, mix: &[(usize, f32)], keep: &[usize]) -> Result<()> {
        self.run(cut_mix_args(src, 0.0, 0.0, dst, mix, keep))
    }

    /// One audio track of `src` as 16 kHz mono samples (-1..1), from
    /// `start` for `length` seconds (or all of it). For finding moments by
    /// their sound.
    pub fn decode_audio(&self, src: &Path, track: usize, start: Option<f64>, length: Option<f64>) -> Result<Vec<f32>> {
        let mut args: Vec<OsString> = vec!["-v".into(), "error".into()];
        if let Some(s) = start {
            args.extend(["-ss".into(), format!("{:.3}", s.max(0.0)).into()]);
        }
        args.extend(["-i".into(), src.into()]);
        if let Some(l) = length {
            args.extend(["-t".into(), format!("{l:.3}").into()]);
        }
        args.extend(["-map".into(), format!("0:a:{track}").into(), "-ac".into(), "1".into(), "-ar".into(), "16000".into(), "-f".into(), "s16le".into(), "pipe:1".into()]);
        let out = self.command().args(args).stdout(Stdio::piped()).stderr(Stdio::piped()).output()
            .map_err(|e| Error::Ffmpeg(format!("could not start {}: {e}", self.exe.display())))?;
        if !out.status.success() {
            return Err(Error::Ffmpeg(String::from_utf8_lossy(&out.stderr).trim().to_string()));
        }
        Ok(out.stdout.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).collect())
    }

    /// How colourful the picture is (0 grey to 1) at each keyframe of
    /// `src`, as (seconds, colour). League turns the screen grey while
    /// you're dead.
    pub fn keyframe_colour(&self, src: &Path) -> Result<Vec<(f64, f32)>> {
        use std::io::Read;
        const W: usize = 64;
        const H: usize = 36;
        let mut child = self.command()
            .args(["-v".into(), "info".into(), "-skip_frame".into(), "nokey".into(), "-i".into(), OsString::from(src),
                "-map".into(), "0:v:0".into(), "-vf".into(), format!("scale={W}:{H},format=rgb24,showinfo").into(),
                "-fps_mode".into(), "passthrough".into(), "-f".into(), "rawvideo".into(), "pipe:1".into()])
            .stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()
            .map_err(|e| Error::Ffmpeg(format!("could not start {}: {e}", self.exe.display())))?;
        let mut stderr = child.stderr.take();
        let times = std::thread::spawn(move || {
            let mut text = String::new();
            if let Some(e) = stderr.as_mut() {
                let _ = e.read_to_string(&mut text);
            }
            text
        });
        let mut colours = Vec::new();
        if let Some(mut out) = child.stdout.take() {
            let mut frame = vec![0u8; W * H * 3];
            while out.read_exact(&mut frame).is_ok() {
                let sat: f32 = frame.chunks_exact(3).map(|p| {
                    let (mx, mn) = (p[0].max(p[1]).max(p[2]) as f32, p[0].min(p[1]).min(p[2]) as f32);
                    (mx - mn) / (mx + 1.0)
                }).sum::<f32>() / (W * H) as f32;
                colours.push(sat);
            }
        }
        let status = child.wait().map_err(|e| Error::Ffmpeg(e.to_string()))?;
        let text = times.join().unwrap_or_default();
        if !status.success() {
            return Err(Error::Ffmpeg(text.lines().rfind(|l| !l.contains("showinfo")).unwrap_or("").trim().to_string()));
        }
        let pts: Vec<f64> = text.lines().filter_map(|l| l.split("pts_time:").nth(1)).filter_map(|r| r.split_whitespace().next()?.parse().ok()).collect();
        Ok(pts.into_iter().zip(colours).collect())
    }

    /// Copy a file as it is, with its first audio track (the main sound)
    /// marked as the one to play; players otherwise pick another track.
    pub fn mark_main_sound(&self, src: &Path, dst: &Path) -> Result<()> {
        self.run(vec![
            "-y".into(), "-v".into(), "error".into(), "-i".into(), src.into(), "-map".into(), "0".into(), "-c".into(), "copy".into(),
            "-disposition:a".into(), "0".into(), "-disposition:a:0".into(), "default".into(), "-movflags".into(), "+faststart".into(), dst.into(),
        ])
    }

    /// Copy a file with only some of its audio tracks (see [`keep_tracks_args`]).
    pub fn keep_tracks(&self, src: &Path, dst: &Path, keep: &[usize]) -> Result<()> {
        self.run(keep_tracks_args(src, dst, keep))
    }

    /// Make the web copy of a clip (see [`web_copy_args`]): on the graphics
    /// card when it can, else on the processor.
    pub fn web_copy(&self, src: &Path, dst: &Path) -> Result<()> {
        self.run(web_copy_args(src, dst, "h264_nvenc")).or_else(|_| self.run(web_copy_args(src, dst, "libx264")))
    }

    /// The web copy of one piece of a file that holds several clips (an
    /// Insights highlight): `length` seconds from `start`.
    pub fn web_copy_piece(&self, src: &Path, start: f64, length: f64, dst: &Path) -> Result<()> {
        let piece = |enc: &str| {
            let mut a = web_copy_args(src, dst, enc);
            let at = a.iter().position(|x| x == "-i").unwrap_or(0);
            a.splice(at..at, ["-ss".into(), format!("{start:.3}").into(), "-t".into(), format!("{length:.3}").into()]);
            a
        };
        self.run(piece("h264_nvenc")).or_else(|_| self.run(piece("libx264")))
    }

    /// The last keyframe at or before `t` (within the 2.5 s before it), if found.
    pub fn keyframe_at_or_before(&self, src: &Path, t: f64) -> Option<f64> {
        let out = self.command().args(keyframes_args(src, t - 2.5, t + 0.1)).stdout(Stdio::null()).stderr(Stdio::piped()).output().ok()?;
        if !out.status.success() {
            return None;
        }
        parse_keyframes(&String::from_utf8_lossy(&out.stderr)).into_iter().filter(|k| *k <= t + 0.0005).fold(None, |best: Option<f64>, k| Some(best.map_or(k, |b| b.max(k))))
    }

    /// Make a smaller copy for sharing (see [`shrink_args`]).
    pub fn shrink(&self, src: &Path, start: f64, length: f64, dst: &Path, video_kbps: u32, height: u32) -> Result<()> {
        self.run(shrink_args(src, start, length, dst, video_kbps, height))
    }

    pub fn thumbnail(&self, src: &Path, at: f64, dst: &Path) -> Result<()> {
        self.run(thumbnail_args(src, at, dst))
    }

    /// One full-resolution frame as PNG bytes.
    pub fn frame_png(&self, src: &Path, at: f64) -> Result<Vec<u8>> {
        let out = self
            .command()
            .args(frame_args(src, at))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map_err(|e| Error::Ffmpeg(format!("could not start {}: {e}", self.exe.display())))?;
        if out.status.success() && out.stdout.starts_with(b"\x89PNG") {
            Ok(out.stdout)
        } else {
            Err(Error::Ffmpeg(String::from_utf8_lossy(&out.stderr).trim().to_string()))
        }
    }

    /// Full-resolution frame, written beside `dst` first so a failure leaves
    /// any existing picture in place.
    pub fn poster(&self, src: &Path, at: f64, dst: &Path) -> Result<()> {
        let tmp = dst.with_extension("tmp.jpg");
        self.run(poster_args(src, at, &tmp))?;
        std::fs::rename(&tmp, dst).map_err(|e| Error::Ffmpeg(format!("could not save {}: {e}", dst.display())))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keyframe_times_are_read_from_showinfo() {
        let err = "[Parsed_showinfo_0 @ 0x5] n:   0 pts: 121281 pts_time:2.02135 duration: 1000 fmt:yuv420p iskey:1\n\
                   frame=    1 fps=0.0 q=-0.0 size=N/A time=00:00:02.02\n\
                   [Parsed_showinfo_0 @ 0x5] n:   1 pts: 181281 pts_time:3.02135 duration: 1000 iskey:1\n";
        assert_eq!(parse_keyframes(err), vec![2.02135, 3.02135]);
        assert!(parse_keyframes("nothing here").is_empty());
    }

    #[test]
    fn reads_jpeg_width() {
        let dir = std::env::temp_dir().join(format!("riftclip-jpeg-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        // SOI, an APP0 segment, then a baseline frame header 2560 x 1440.
        let mut jpeg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x04, 0x4A, 0x46];
        jpeg.extend([0xFF, 0xC0, 0x00, 0x11, 0x08, 0x05, 0xA0, 0x0A, 0x00, 0x03]);
        let path = dir.join("a.jpg");
        std::fs::write(&path, &jpeg).unwrap();
        assert_eq!(jpeg_width(&path), Some(2560));
        std::fs::write(&path, b"not a jpeg").unwrap();
        assert_eq!(jpeg_width(&path), None);
        assert_eq!(jpeg_width(&dir.join("missing.jpg")), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn poster_keeps_full_resolution() {
        let args: Vec<String> = poster_args(Path::new("in.mp4"), 120.0, Path::new("out.jpg")).iter().map(|a| a.to_string_lossy().into_owned()).collect();
        assert!(!args.iter().any(|a| a.starts_with("scale=")));
        assert!(args.windows(2).any(|w| w == ["-ss", "120.000"]));
    }
}
