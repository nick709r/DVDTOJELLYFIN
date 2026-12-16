import type Database from "better-sqlite3";
import { scryptSync, timingSafeEqual } from "node:crypto";
import type { SetupRepository, SetupState } from "../../contracts/repositories.js";

interface SetupRow {
  setup_complete: number;
  admin_username: string | null;
  setup_completed_at: string | null;
  password_change_required: number;
}

export class SqliteSetupRepository implements SetupRepository {
  constructor(private readonly db: Database.Database) {}

  get(): SetupState {
    const row = this.db.prepare(`
      SELECT setup_complete, admin_username, setup_completed_at, password_change_required
      FROM setup_state WHERE id = 1
    `).get() as SetupRow | undefined;
    if (!row) throw new Error("Persistent setup state is missing");
    return {
      setupComplete: row.setup_complete === 1,
      adminUsername: row.admin_username,
      setupCompletedAt: row.setup_completed_at,
      passwordChangeRequired: row.password_change_required === 1
    };
  }

  complete(username: string, salt: string, passwordHash: string): SetupState {
    if (this.get().setupComplete) throw new Error("Initial setup has already been completed");
    const timestamp = new Date().toISOString();
    const result = this.db.prepare(`
      UPDATE setup_state SET setup_complete = 1, admin_username = ?,
        admin_password_salt = ?, admin_password_hash = ?, setup_completed_at = ?
      WHERE id = 1 AND setup_complete = 0
    `).run(username, salt, passwordHash, timestamp);
    if (result.changes !== 1) throw new Error("Initial setup has already been completed");
    return this.get();
  }

  updatePassword(salt: string, passwordHash: string): void {
    const result = this.db.prepare(`
      UPDATE setup_state SET admin_password_salt = ?, admin_password_hash = ?, password_change_required = 0
      WHERE id = 1 AND setup_complete = 1
    `).run(salt, passwordHash);
    if (result.changes !== 1) throw new Error("Administrator account is not configured");
  }

  authenticate(username: string, password: string): boolean {
    const row = this.db.prepare(`
      SELECT admin_password_salt, admin_password_hash FROM setup_state
      WHERE id = 1 AND setup_complete = 1 AND admin_username = ?
    `).get(username) as { admin_password_salt: string; admin_password_hash: string } | undefined;
    const dummySalt = "00000000000000000000000000000000";
    const dummyHash = scryptSync("__autodisc_dummy_password__", Buffer.from(dummySalt, "hex"), 64);
    const salt = row ? Buffer.from(row.admin_password_salt, "hex") : Buffer.from(dummySalt, "hex");
    const candidate = scryptSync(password, salt, 64);
    const expected = row ? Buffer.from(row.admin_password_hash, "hex") : dummyHash;
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  }
}
