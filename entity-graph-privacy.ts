/**
 * Privacy filters for the entity-graph endpoints: GET /api/koi/entity/resolve,
 * GET /api/koi/entity/neighborhood, and POST /api/koi/entity (resolve / neighborhood
 * query types). The entity `documents` path already gates on koi_memories via
 * buildPrivacyFilter; this module gives the graph paths the same guarantee so an
 * anonymous caller can't read the names and relationships of private-derived entities
 * through any one of them.
 *
 * entity_registry, koi_relationships and koi_entity_chunk_links have no is_private
 * column. An entity's privacy is derived from the documents it is linked to, via
 * koi_entity_chunk_links.entity_uri = entity_registry.fuseki_uri -> koi_memories
 * (joined on koi_memories.rid = koi_entity_chunk_links.document_rid), the same join
 * and the same is_private signal the documents path uses.
 *
 * An entity is "private-only" when it has at least one document link and NONE of its
 * linked documents is public. Private-only entities are hidden from anonymous callers.
 * Entities that have a public link (public-only or mixed visibility) stay visible, and
 * so do entities with no document links at all -- they were not derived from any private
 * document. This matches buildPrivacyFilter's treatment of koi_memories (a NULL
 * is_private counts as public) and keeps mixed-visibility entities visible.
 *
 * Pure functions, so they can be tested without a database. Authenticated callers
 * (a valid @regen.network session token) get "" -- no filter, the full graph.
 */

/**
 * SQL boolean: the entity identified by `uriExpr` is private-only. `uriExpr` is a
 * fuseki_uri SQL expression -- a correlated column reference such as
 * `entity_registry.fuseki_uri` / `es.fuseki_uri`, or a bound placeholder like `$1`.
 */
export function entityIsPrivateOnlySql(uriExpr: string): string {
  return (
    `(EXISTS (SELECT 1 FROM koi_entity_chunk_links l WHERE l.entity_uri = ${uriExpr})` +
    ` AND NOT EXISTS (SELECT 1 FROM koi_entity_chunk_links l` +
    ` JOIN koi_memories m ON m.rid = l.document_rid` +
    ` WHERE l.entity_uri = ${uriExpr} AND (m.is_private = FALSE OR m.is_private IS NULL)))`
  );
}

/** SQL boolean: the entity identified by `uriExpr` is visible to anonymous callers. */
export function entityVisibleToAnonSql(uriExpr: string): string {
  return `(NOT ${entityIsPrivateOnlySql(uriExpr)})`;
}

/**
 * WHERE fragment (leading " AND ") restricting entity_registry rows to those an
 * anonymous caller may see. "" for authenticated callers (full visibility).
 * Used in the resolve queries, whose entity_matches CTE selects FROM entity_registry.
 */
export function entityResolvePrivacyClause(
  isAuthenticated: boolean,
  uriExpr: string = 'entity_registry.fuseki_uri',
): string {
  if (isAuthenticated) return '';
  return ` AND ${entityVisibleToAnonSql(uriExpr)}`;
}

/**
 * WHERE fragment (leading " AND ") for the neighborhood edges CTE. Drops any edge
 * whose neighbor -- the endpoint that is not the resolved entity (bound as
 * `resolvedIdParam`) -- is private-only. Every edge touches the resolved entity,
 * which is gated separately, so filtering the other endpoint hides every
 * private-only name, uri and relationship from the returned graph. The nodes are
 * derived from the surviving edges, so they need no separate filter.
 * "" for authenticated callers.
 */
export function neighborhoodEdgePrivacyClause(
  isAuthenticated: boolean,
  resolvedIdParam: string = '$1',
): string {
  if (isAuthenticated) return '';
  const other =
    `(CASE WHEN r.subject_entity_id = ${resolvedIdParam}` +
    ` THEN r.object_entity_id ELSE r.subject_entity_id END)`;
  return (
    ` AND NOT EXISTS (SELECT 1 FROM entity_registry es` +
    ` WHERE es.id = ${other} AND ${entityIsPrivateOnlySql('es.fuseki_uri')})`
  );
}

/**
 * The alias-match parameter for /api/koi/entity/resolve. On prod `entity_registry.aliases`
 * is TEXT[] (migration 036), matched with `aliases @> ARRAY[$n]::text[]`, so the bound
 * value is the plain lowercased label. The original code bound `JSON.stringify([label])`
 * and matched with `aliases @> $n::jsonb`, which raised
 * `operator does not exist: text[] @> jsonb` and made every resolve call return HTTP 500.
 */
export function aliasLookupParam(label: string): string {
  return label.toLowerCase();
}
