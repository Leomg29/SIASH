"use strict";

const DEFAULT_BOOTSTRAP_LOCK_KEY = "1397312840";

/**
 * Runs every schema/bootstrap step on one checked-out PostgreSQL connection.
 * The transaction-scoped advisory lock serializes concurrent app startups and
 * is automatically released on COMMIT, ROLLBACK, or connection termination.
 */
async function withPgBootstrapTransaction(pool, runSteps, options = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool is required");
  if (typeof runSteps !== "function") throw new TypeError("Bootstrap steps must be a function");
  const lockKey = options.lockKey ?? DEFAULT_BOOTSTRAP_LOCK_KEY;
  if (!/^-?\d+$/.test(String(lockKey))) throw new TypeError("Advisory lock key must be an integer");

  const client = await pool.connect();
  let transactionOpen = false;
  let releaseError;
  try {
    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [String(lockKey)]);
    const result = await runSteps(client);
    await client.query("COMMIT");
    transactionOpen = false;
    return result;
  } catch (error) {
    if (transactionOpen) {
      try {
        await client.query("ROLLBACK");
      } catch (rollbackError) {
        // Preserve the original bootstrap failure and discard a client that could not roll back.
        releaseError = rollbackError;
      }
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

module.exports = withPgBootstrapTransaction;
