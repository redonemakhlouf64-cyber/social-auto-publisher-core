/**
 * Audit logging helper. Safe to call even if the DB write fails (never throws).
 */

import type { Database } from '../db';

export async function writeAuditLogSafe(
  db: Database,
  userId?: string | null,
  action: string = 'unspecified',
  targetType?: string | null,
  targetId?: string | null,
  metadata?: unknown,
  ip?: string | null,
  userAgent?: string | null,
): Promise<void> {
  try {
    await db.writeAuditLog({
      userId,
      action,
      targetType,
      targetId,
      metadata: metadata ? (metadata as Record<string, unknown>) : undefined,
      ip,
      userAgent,
    });
  } catch {
    // Swallow audit failures so they never break the main flow.
  }
}
