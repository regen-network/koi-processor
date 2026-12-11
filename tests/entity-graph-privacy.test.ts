// bun test tests/entity-graph-privacy.test.ts
//
// The entity-graph endpoints (resolve, neighborhood, and POST /api/koi/entity)
// must hide "private-only" entities -- those linked only to private documents --
// from anonymous callers, and must not 500 on the alias lookup. These are pure
// SQL-fragment builders, so the generated SQL is asserted directly, with no DB.
//
// NEGATIVE CONTROLS: every filter returns "" for an authenticated caller (full
// graph), and the alias parameter is a plain lowercased string, never the JSON
// array the old `aliases @> $n::jsonb` code bound (which 500'd every resolve call).
import { describe, expect, test } from "bun:test";
import {
  entityIsPrivateOnlySql,
  entityVisibleToAnonSql,
  entityResolvePrivacyClause,
  neighborhoodEdgePrivacyClause,
  aliasLookupParam,
} from "../entity-graph-privacy.ts";

const PRIVATE_ONLY = (uri: string) =>
  `(EXISTS (SELECT 1 FROM koi_entity_chunk_links l WHERE l.entity_uri = ${uri})` +
  ` AND NOT EXISTS (SELECT 1 FROM koi_entity_chunk_links l` +
  ` JOIN koi_memories m ON m.rid = l.document_rid` +
  ` WHERE l.entity_uri = ${uri} AND (m.is_private = FALSE OR m.is_private IS NULL)))`;

describe("entityIsPrivateOnlySql", () => {
  test("has-a-link AND no-public-link, keyed on the given uri expression", () => {
    expect(entityIsPrivateOnlySql("es.fuseki_uri")).toBe(PRIVATE_ONLY("es.fuseki_uri"));
  });
  test("derives privacy from koi_memories.is_private via koi_entity_chunk_links", () => {
    const sql = entityIsPrivateOnlySql("$1");
    expect(sql).toContain("koi_entity_chunk_links");
    expect(sql).toContain("JOIN koi_memories m ON m.rid = l.document_rid");
    expect(sql).toContain("m.is_private = FALSE OR m.is_private IS NULL");
  });
  test("never uses the jsonb operator that broke resolve", () => {
    expect(entityIsPrivateOnlySql("$1")).not.toContain("jsonb");
    expect(entityIsPrivateOnlySql("$1")).not.toContain("@>");
  });
});

describe("entityVisibleToAnonSql", () => {
  test("is the negation of private-only", () => {
    expect(entityVisibleToAnonSql("entity_registry.fuseki_uri")).toBe(
      `(NOT ${PRIVATE_ONLY("entity_registry.fuseki_uri")})`,
    );
  });
});

describe("entityResolvePrivacyClause", () => {
  test("authenticated callers get no filter (full graph)", () => {
    expect(entityResolvePrivacyClause(true)).toBe("");
    expect(entityResolvePrivacyClause(true, "e.fuseki_uri")).toBe("");
  });
  test("anonymous callers get an ' AND <visible>' clause on entity_registry by default", () => {
    expect(entityResolvePrivacyClause(false)).toBe(
      ` AND (NOT ${PRIVATE_ONLY("entity_registry.fuseki_uri")})`,
    );
  });
  test("anonymous clause honors a custom uri expression", () => {
    expect(entityResolvePrivacyClause(false, "e.fuseki_uri")).toBe(
      ` AND (NOT ${PRIVATE_ONLY("e.fuseki_uri")})`,
    );
  });
  test("the clause begins with ' AND ' so it can be appended to a WHERE group", () => {
    expect(entityResolvePrivacyClause(false).startsWith(" AND ")).toBe(true);
  });
});

describe("neighborhoodEdgePrivacyClause", () => {
  test("authenticated callers get no filter (full graph)", () => {
    expect(neighborhoodEdgePrivacyClause(true)).toBe("");
    expect(neighborhoodEdgePrivacyClause(true, "$3")).toBe("");
  });
  test("anonymous callers drop edges whose neighbor (the non-resolved end) is private-only", () => {
    const other = "(CASE WHEN r.subject_entity_id = $1 THEN r.object_entity_id ELSE r.subject_entity_id END)";
    expect(neighborhoodEdgePrivacyClause(false)).toBe(
      ` AND NOT EXISTS (SELECT 1 FROM entity_registry es WHERE es.id = ${other} AND ${PRIVATE_ONLY("es.fuseki_uri")})`,
    );
  });
  test("honors a custom resolved-id parameter", () => {
    expect(neighborhoodEdgePrivacyClause(false, "$5")).toContain("r.subject_entity_id = $5");
  });
  test("checks the neighbor, not the resolved entity, and never uses jsonb", () => {
    const sql = neighborhoodEdgePrivacyClause(false);
    expect(sql).toContain("FROM entity_registry es");
    expect(sql).not.toContain("jsonb");
  });
});

describe("aliasLookupParam", () => {
  test("lowercases the label", () => {
    expect(aliasLookupParam("Regen Network")).toBe("regen network");
    expect(aliasLookupParam("BCT")).toBe("bct");
  });
  test("is a plain string, not the JSON array the jsonb code bound (regression guard)", () => {
    const param = aliasLookupParam("Regen");
    expect(param).toBe("regen");
    expect(param.includes("[")).toBe(false);
    expect(param.includes('"')).toBe(false);
  });
});
