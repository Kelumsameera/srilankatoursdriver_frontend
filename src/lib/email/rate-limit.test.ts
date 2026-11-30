import "server-only";
import { emailCollection, ensureEmailIndexes } from "./mongo";

interface RateLimitDoc {
  _id: string;
  count: number;
  resetAt: Date;
}

/**
 * Durable fixed-window rate limiting.
 * Supports concurrent requests across Vercel instances.
 */
export async function checkEmailRateLimit(
  key: string,
  limit: number,
  windowMs: number,
): Promise<{
  allowed: boolean;
  retryAfterMs: number;
}> {
  await ensureEmailIndexes();

  const now = Date.now();
  const nowDate = new Date(now);
  const resetAt = new Date(now + windowMs);

  const collection = await emailCollection<RateLimitDoc>("email_rate_limits");

  const update = [
    {
      $set: {
        count: {
          $cond: [
            {
              $gt: [{ $ifNull: ["$resetAt", new Date(0)] }, nowDate],
            },
            {
              $add: [{ $ifNull: ["$count", 0] }, 1],
            },
            1,
          ],
        },

        resetAt: {
          $cond: [
            {
              $gt: [{ $ifNull: ["$resetAt", new Date(0)] }, nowDate],
            },
            "$resetAt",
            resetAt,
          ],
        },
      },
    },
  ];

  const options = {
    returnDocument: "after" as const,
    includeResultMetadata: false as const,
  };

  let result: RateLimitDoc | null;

  try {
    result = await collection.findOneAndUpdate({ _id: key }, update, {
      ...options,
      upsert: true,
    });
  } catch (error) {
    // Handle a concurrent insert using the same key.
    if (typeof error !== "object" || error === null || !("code" in error) || error.code !== 11000) {
      throw error;
    }

    result = await collection.findOneAndUpdate({ _id: key }, update, {
      ...options,
      upsert: false,
    });
  }

  // Fail closed if the rate-limit record cannot be updated.
  if (!result) {
    return {
      allowed: false,
      retryAfterMs: windowMs,
    };
  }

  if (result.count > limit) {
    return {
      allowed: false,
      retryAfterMs: Math.max(0, result.resetAt.getTime() - now),
    };
  }

  return {
    allowed: true,
    retryAfterMs: 0,
  };
}
