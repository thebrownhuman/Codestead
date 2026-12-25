import type { PoolClient } from "pg";

import { pool } from "@/lib/db/client";

/** Waits until `count` other connections wait for an advisory lock that `holder` has. */
export async function waitForAdvisoryWaiters(holder: PoolClient, count: number) {
  const [{ pid }] = (await holder.query<{ pid: number }>("select pg_backend_pid() as pid")).rows;
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const { rows } = await pool.query<{ waiting: number }>(
      `select count(distinct waiter.pid)::int as waiting
         from pg_locks held
         join pg_locks waiter
           on waiter.locktype = held.locktype
          and waiter.database is not distinct from held.database
          and waiter.classid is not distinct from held.classid
          and waiter.objid is not distinct from held.objid
          and waiter.objsubid is not distinct from held.objsubid
        where held.pid = $1 and held.locktype = 'advisory' and held.granted
          and waiter.pid <> held.pid and not waiter.granted`,
      [pid],
    );
    if (rows[0]!.waiting >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Fewer than ${count} connections reached the held advisory lock.`);
}
