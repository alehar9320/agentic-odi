## Summary

Implements the `links_suggest` MCP tool that proposes typed links for an entity based on token overlap similarity, as specified in issue #1013.

## Changes

### Core Implementation
- **`packages/core/src/agentic_odi_core/similarity.py`**: Extracted `token_overlap` function (Jaccard similarity over normalized tokens) from `similar()` as the single Jaccard implementation with tests
- **`packages/core/src/agentic_odi_core/contract.py`**: Added `links_suggest` to `ToolName` enum and `ToolSpec` with `effect=READ`
- **`packages/core/src/agentic_odi_core/__init__.py`**: Exported `normalize` and `token_overlap`

### MCP Server
- **`apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py`**:
  - Added `ENTITY_TEXT_FIELDS` constant mapping entity types to text fields for similarity computation
  - Added `ENTITY_LIST_METHODS` constant mapping entity types to repository list methods
  - Implemented `links_suggest` handler with:
    - Jaccard scoring via `token_overlap` over `ENTITY_TEXT_FIELDS`
    - Candidates filtered by `LINK_PAIR_RULES` and existing links (both directions excluded)
    - Minimum score threshold of 0.35
    - Max suggestions capped at 20
    - Stable ordering by `(-score, target_id)`

### CLI
- **`apps/cli/src/agentic_odi_cli/backend.py`**: Added `_links_suggest` stub with `NotImplementedError`

### Tests
- **`apps/mcp-server/tests/test_server_tools.py`**: Added 6 test cases:
  - `test_links_suggest_identical_statements_rank_first`
  - `test_links_suggest_unrelated_text_below_threshold`
  - `test_links_suggest_excludes_already_linked_pairs`
  - `test_links_suggest_two_calls_return_same_order`
  - `test_links_suggest_max_suggestions_clamped_to_20`
  - `test_links_suggest_is_a_read_tool`
- **`packages/core/tests/test_similarity.py`**: Added 4 tests for `token_overlap`
- **`packages/core/tests/test_capability_manifest.py`**: Added `links_suggest` to read exceptions

### Generated Files
- **`tests/contract/test_contract_snapshot.py`**: Updated contract snapshot with fixture
- **`docs/integration.md`**: Regenerated integration guide

## Verification

All relevant tests pass (66 tests):
- 39 tests in `test_server_tools.py` (including 6 new `links_suggest` tests)
- 4 tests in `test_contract_snapshot.py`
- 15 tests in `test_similarity.py` (including 4 new `token_overlap` tests)
- 8 tests in `test_capability_manifest.py`

Linting and formatting checks pass:
- `ruff check` ✓
- `ruff format --check` ✓
- `version parity` ✓
- `docs_index --check` ✓
- `doc_check` ✓
- `bandit` ✓

Co-authored-by: agent <agent@kilo.ai>