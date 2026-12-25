// HDR and Dolby Vision files for the tests and checks.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const toHdr = 'format=yuv444p10le,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,zscale=t=linear:npl=203,format=gbrpf32le,zscale=p=bt2020:t=smpte2084:m=bt2020nc:r=limited:npl=203,format=yuv420p10le';
/** An HDR10 film from FFmpeg inputs. */
export const makeHdr = (path, inputs, more = []) => promisify(execFile)('ffmpeg', ['-v', 'error', '-y', ...inputs, '-vf', toHdr, '-c:v', 'libx265', '-preset', 'ultrafast',
  '-x265-params', 'log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc', '-tag:v', 'hvc1', ...more, path]);

/** Marks an HEVC MP4 as Dolby Vision, as FFmpeg reads it: a dvcC box in its sample description. */
export function asDolbyVision(bytes, profile, compatibility) {
  const box = Buffer.alloc(32); box.writeUInt32BE(32, 0); box.write('dvcC', 4); box[8] = 1; box.writeUInt16BE(profile << 9 | 6 << 3 | 5, 10); box[12] = compatibility << 4;
  let at = 0, end = bytes.length;
  const grown = Buffer.from(bytes);
  for (const [name, skip] of [['moov', 8], ['trak', 8], ['mdia', 8], ['minf', 8], ['stbl', 8], ['stsd', 16], ['hvc1', 0]]) {
    while (at < end && bytes.toString('latin1', at + 4, at + 8) !== name) at += bytes.readUInt32BE(at);
    const size = bytes.readUInt32BE(at); grown.writeUInt32BE(size + box.length, at); end = at + size; at += name === 'hvc1' ? size : skip;
  }
  return Buffer.concat([grown.subarray(0, end), box, grown.subarray(end)]);
}
