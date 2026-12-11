import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { z } from "zod";
import type { SiegeRecord } from "../shared/modes/siege.ts";
import { siegeRecordsPath } from "./paths.ts";

const SiegeRecordSchema: z.ZodType<SiegeRecord> = z.looseObject({ waves: z.number(), avgScale: z.number(), date: z.string() });

function readAll(dataDir: string): Map<string, SiegeRecord> {
  const records = new Map<string, SiegeRecord>();
  const file = siegeRecordsPath(dataDir);
  if (!existsSync(file)) return records;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (raw && typeof raw === "object") {
      for (const [id, value] of Object.entries(raw)) {
        const record = SiegeRecordSchema.safeParse(value);
        if (record.success) records.set(id, record.data);
      }
    }
  } catch {
    // why: a damaged records file should never prevent an Endless run from starting.
  }
  return records;
}

export function loadSiegeRecord(dataDir: string, quizId: string): SiegeRecord | null {
  return readAll(dataDir).get(quizId) ?? null;
}

export function saveSiegeRecord(dataDir: string, quizId: string, record: SiegeRecord): void {
  const all = readAll(dataDir);
  all.set(quizId, record);
  const file = siegeRecordsPath(dataDir);
  writeFileSync(`${file}.tmp`, JSON.stringify(Object.fromEntries(all), null, 2));
  // why: a crash during the write must leave previous quiz records readable.
  renameSync(`${file}.tmp`, file);
}
