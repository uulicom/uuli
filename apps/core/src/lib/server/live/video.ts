// Local files only. Let the system player decide whether it can decode the tracks.
export const videoPath = (path: string) => /[.](mp4|mov|m4v|webm)$/i.test(path);

export function videoType(path: string, bytes: Buffer, size = bytes.length) {
  if (!videoPath(path) || bytes.length < 16) return null;
  if (/[.]webm$/i.test(path)) {
    return bytes.readUInt32BE(0) === 0x1a45dfa3 &&
      bytes.subarray(4, 256).includes(Buffer.from('4282847765626d', 'hex'))
      ? 'video/webm'
      : null;
  }
  const length = bytes.readUInt32BE(0);
  if (length < 16 || length > size || bytes.toString('latin1', 4, 8) !== 'ftyp') return null;
  const brand = bytes.toString('latin1', 8, 12);
  if (brand === 'qt  ') return 'video/quicktime';
  return /^(?:iso[m0-9]|mp4[12]|avc1|M4V |dash|MSNV)$/i.test(brand) ? 'video/mp4' : null;
}
