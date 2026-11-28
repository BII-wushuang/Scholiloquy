// Each device writes one snapshot. Records merge independently so editing a note
// or deleting a reply offline does not replace another device's entire book.
export type Rows = Record<string, { value: unknown; time: number }>;
export type Versions = Record<string, { value: unknown; time: number; device: string }>;
export interface DriveCheckpoint { shadow: Rows; versions: Versions }
export function mergeDriveRecords(local: Rows, before: DriveCheckpoint, incoming: Versions[], device: string, now: number) {
  const versions: Versions = { ...before.versions };
  for (const batch of incoming) {
    for (const [key, row] of Object.entries(batch)) {
      const old = versions[key];
      if (!old || row.time > old.time || (row.time === old.time && row.device > old.device)) versions[key] = row;
    }
  }
  for (const key of new Set([...Object.keys(local), ...Object.keys(before.shadow)])) {
    const current = local[key];
    const previous = before.shadow[key];
    const value = current?.value ?? null;
    if (JSON.stringify(previous?.value ?? null) === JSON.stringify(value)) continue;
    const existing = versions[key];
    if (existing && JSON.stringify(existing.value) === JSON.stringify(value)) continue;
    // A missing whole book is not a delete signal (external files and temporary
    // library unavailability). Library removals are explicit dated book records.
    if (!current && !local['book/' + key.split('/')[1]]) continue;
    const observed = before.versions[key]?.time ?? 0;
    const time = Math.max(observed + 1, current?.time || now);
    if (!existing || time > existing.time || (time === existing.time && device >= existing.device)) {
      versions[key] = { value, time, device };
    }
  }
  return versions;
}
