type Dates = [start: string, end: string];
export function sampleCertificate(o?: {
  gl?: Dates;
  auto?: Dates;
  wc?: Dates;
  wcPolicy?: string;
  bond?: Dates;
  fields?: boolean;
  letters?: boolean;
  rotate?: boolean;
}): Uint8Array;
