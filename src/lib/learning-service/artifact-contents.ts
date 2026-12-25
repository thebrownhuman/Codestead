import type { PoolClient } from "pg";

type JsonRecord = Readonly<Record<string, unknown>>;

/**
 * Many activities share one assessment bank. Read each bank once by id instead
 * of repeating its JSON on every activity row; the content of a stored artifact
 * can never change, so a second statement sees the same bank.
 */
export async function loadArtifactContents(
  client: PoolClient,
  artifactIds: readonly string[],
): Promise<ReadonlyMap<string, JsonRecord>> {
  const ids = [...new Set(artifactIds)];
  if (!ids.length) return new Map();
  const { rows } = await client.query<{ id: string; content: JsonRecord }>(
    `select id,content from curriculum_artifact where id=any($1::uuid[])`,
    [ids],
  );
  return new Map(rows.map((row) => [row.id, row.content]));
}
