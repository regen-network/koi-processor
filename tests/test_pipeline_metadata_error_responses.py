"""Metadata API error responses don't leak exception detail to callers (offline).

Each metadata handler's generic ``except`` block must return a fixed
``"error": "internal error"`` string, never ``str(e)``. An anonymous caller must not
be able to read the exception message, which can carry connection detail such as the
``POSTGRES_URL`` (host, user, password). The RID-bearing error logs use ``%r`` plus the
exception *type*, not an f-string interpolating the raw message and the unquoted RID, so
a newline in the request path can't forge log lines (log injection).

NEGATIVE CONTROL: on the base commit these blocks return ``"error": str(e)``, so the
SENTINEL planted in the exception message appears in the response body and every
``SENTINEL not in blob`` assertion fails. With the fix they pass. No database and no
network are touched -- ``asyncpg.connect`` (or, for the CAT chain, the CAT module) is
monkeypatched to raise.
"""
from __future__ import annotations

import asyncio
import importlib
import json
import pathlib
import sys
import types

import pytest

REPO = pathlib.Path(__file__).resolve().parents[1]
API_DIR = REPO / "api"

# Stands in for secret detail an exception message could carry (e.g. a POSTGRES_URL
# with credentials). If any handler echoes str(e), this lands in the response body.
SENTINEL = "postgresql://koi:s3cr3t-do-not-leak@10.0.0.1:5432/koi"
RID = "orn:regen.document:github/acme/secret-repo"


@pytest.fixture
def pm(monkeypatch):
    monkeypatch.setenv("POSTGRES_URL", "postgresql://u:p@localhost:5432/db")  # mocked; never dialed
    monkeypatch.syspath_prepend(str(API_DIR))
    sys.modules.pop("pipeline_metadata_api", None)
    return importlib.import_module("pipeline_metadata_api")


def _raise_sentinel(*args, **kwargs):
    raise RuntimeError(f"connection failed: {SENTINEL}")


def test_list_rids_hides_exception_detail(pm, monkeypatch):
    import asyncpg
    monkeypatch.setattr(asyncpg, "connect", _raise_sentinel)
    # Pass ints for the Query params so the (unreached) pagination echo stays serializable.
    result = asyncio.run(pm.list_available_rids(limit=50, offset=0, user_email=None))
    blob = json.dumps(result)
    assert SENTINEL not in blob, f"exception detail leaked into response: {blob}"
    assert result["error"] == "internal error"
    assert result["rids"] == []


def test_rid_lookup_hides_exception_detail(pm, monkeypatch):
    import asyncpg
    monkeypatch.setattr(asyncpg, "connect", _raise_sentinel)
    result = asyncio.run(pm.rid_lookup(rid=RID, user_email=None))
    blob = json.dumps(result)
    assert SENTINEL not in blob, f"exception detail leaked into response: {blob}"
    assert result["error"] == "internal error"
    assert result["found"] is False
    assert result["documents"] == []


def test_provenance_hides_exception_detail(pm, monkeypatch):
    import asyncpg
    monkeypatch.setattr(asyncpg, "connect", _raise_sentinel)
    result = asyncio.run(pm.get_document_provenance(rid=RID, user_email=None))
    blob = json.dumps(result)
    assert SENTINEL not in blob, f"exception detail leaked into response: {blob}"
    assert result["error"] == "internal error"
    assert result["found"] is False


def test_cat_chain_hides_exception_detail(pm, monkeypatch):
    # Force the generic except by making the (stubbed) CAT module's initialize() raise.
    fake = types.ModuleType("cat_receipt_chain")

    class CATReceiptChain:
        async def initialize(self):
            raise RuntimeError(f"init failed: {SENTINEL}")

        async def get_provenance_report(self, rid):  # pragma: no cover
            return {}

    fake.CATReceiptChain = CATReceiptChain
    monkeypatch.setitem(sys.modules, "cat_receipt_chain", fake)
    result = asyncio.run(pm.get_cat_receipt_chain(rid=RID))
    blob = json.dumps(result)
    assert SENTINEL not in blob, f"exception detail leaked into response: {blob}"
    assert result["error"] == "internal error"
    assert result["found"] is False
