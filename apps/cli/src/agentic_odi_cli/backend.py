"""Backend abstraction for the CLI.

Two backends implement the same :class:`Backend` seam:

* :class:`LocalBackend` runs the ODI logic directly against a local SQLite
  store (no server required).
* :class:`MCPBackend` delegates to a remote MCP server over HTTP, which may be
  a local ``python -m agentic_odi_mcp_server`` process or a hosted endpoint.

Commands resolve a backend once from the options stored on
:mod:`agentic_odi_cli.context`. Keeping the local and remote paths behind one interface
means the same command works against either, and a future hosted backend only
has to implement ``call``.
"""

from __future__ import annotations

import asyncio
import json
import os
import sqlite3
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

import typer

if TYPE_CHECKING:
    from agentic_odi_core import ODIService
    from fastmcp.client.transports import SSETransport, StreamableHttpTransport

# Kept as literals so importing the CLI does not pull in the core package
# (``agentic-odi --version`` must stay lightweight). ``tests/contract`` asserts
# these keys match ``agentic_odi_core.contract.TOOL_NAMES``.

DEFAULT_BACKEND = "local"
DEFAULT_MCP_URL = "http://localhost:8000/mcp"

_VALUE_RANGE_ERROR = "importance and satisfaction must be between 1.0 and 10.0"
_SAMPLE_METHOD_ERROR = (
    "score_method 'estimate' cannot carry a sample count above 1; "
    "use 'survey' or 'import' when people were asked"
)

_CUSTOMER_VALUE_FIELDS = (
    "direction",
    "unit_of_measure",
    "object_of_control",
    "contextual_clarifier",
    "statement",
    "importance",
    "satisfaction",
    "value_metrics",
)

_BUSINESS_VALUE_FIELDS = {
    "category": "category",
    "business_statement": "statement",
    "detail": "detail",
    "estimated_annual_value": "estimated_annual_value",
    "confidence": "confidence",
}


def _score(args: dict[str, Any], name: str) -> float | None:
    """One score cell: absent or null stays absent, never a zero.

    An outcome captured before anyone scored it is legal, and a row of a spreadsheet
    that names only importance must not be turned into ``0`` for the other column.
    """
    value = args.get(name)
    return None if value is None else float(value)


class BackendError(Exception):
    """A user-facing failure: not found, invalid input, or unreachable server.

    ``suggestion`` (when given) is rendered as a trailing hint so the user has a
    next action instead of just a red line.
    """

    def __init__(self, message: str, suggestion: str | None = None) -> None:
        super().__init__(message)
        self.suggestion = suggestion

    @property
    def message(self) -> str:
        return self.args[0] if self.args else ""


class StoreUnavailableError(BackendError):
    """The local store could not be reached (locked or unopenable).

    Distinct from a plain ``BackendError`` so ``AutoBackend`` can tell "the
    local store answered with a domain refusal" (surface it; never silently
    use another store) from "the local store is unavailable" (the one case
    falling back to MCP is correct). Subclasses ``BackendError`` so every
    existing handler keeps working.
    """


def mcp_timeout() -> float:
    """Resolve the MCP call timeout in seconds (``AGENTIC_ODI_MCP_TIMEOUT``)."""
    from agentic_odi_core import MCPConnectionConfig

    return MCPConnectionConfig.from_env().timeout


def _validation_summary(exc: Exception) -> str:
    """One line naming the first field a model rejected."""
    errors = getattr(exc, "errors", None)
    if not callable(errors):
        return str(exc)
    try:
        first = errors()[0]
    except (IndexError, TypeError):
        return str(exc)
    location = ".".join(str(part) for part in first.get("loc", ()))
    return f"{location}: {first.get('msg', exc)}" if location else str(first.get("msg", exc))


def _validation_message(exc: Exception) -> str:
    errors = getattr(exc, "errors", None)
    if callable(errors):
        try:
            first = errors()[0]
        except (IndexError, TypeError):
            return str(exc)
        return f"Invalid customer outcome: {first.get('msg', exc)}"
    return f"Invalid customer outcome: {exc}"


class Backend(ABC):
    @abstractmethod
    def call(self, tool_name: str, args: dict[str, Any]) -> Any:
        """Run ``tool_name`` and return parsed data (dict, list, str, or float)."""


class LocalBackend(Backend):
    """Run ODI logic in-process against a local SQLite store."""

    def __init__(self, db_path: str | None = None) -> None:
        self._db_path = db_path
        self._service: ODIService | None = None

    @property
    def service(self) -> ODIService:
        if self._service is None:
            from agentic_odi_core import ODIService
            from agentic_odi_core.sqlite_repository import SQLiteRepository

            self._service = ODIService(SQLiteRepository(db_path=self._db_path))
        return self._service

    def call(self, tool_name: str, args: dict[str, Any]) -> Any:
        from agentic_odi_core import OdiError, StoreCorrupt, StoreError
        from agentic_odi_core.errors import MigrationError, SchemaVersionError
        from pydantic import ValidationError

        handler = _LOCAL_HANDLERS.get(tool_name)
        if handler is None:
            raise NotImplementedError(f"Unknown tool: {tool_name}")
        try:
            return handler(self, args)
        except StoreCorrupt as exc:
            # A damaged file is a verdict about this store, not an availability
            # problem: surface it with the restore guidance, never answer from
            # another store.
            from agentic_odi_core.recovery import corrupt_store_message

            raise BackendError(corrupt_store_message(exc)) from exc
        except (SchemaVersionError, MigrationError) as exc:
            # A store from a newer build or a failed migration is also a verdict
            # about this store: surface it plainly, never answer from another store.
            raise BackendError(str(exc)) from exc
        except (sqlite3.OperationalError, OSError) as exc:
            raise StoreUnavailableError(str(exc) or "local store unavailable") from exc
        except ValidationError as exc:
            raise BackendError(_validation_summary(exc)) from exc
        except StoreError as exc:
            # IntentStore's unopenable/locked-store refusal.
            raise StoreUnavailableError(str(exc)) from exc
        except OdiError as exc:
            raise BackendError(str(exc)) from exc

    def _add_job(self, args: dict[str, Any]) -> dict[str, Any]:
        job = self.service.add_job(name=args["name"], description=args.get("description"))
        return job.model_dump()

    def _get_jobs(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        kwargs: dict[str, Any] = {}
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        return [job.model_dump() for job in self.service.get_jobs(**kwargs)]

    def _get_job(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import job_not_found

        job_id = args["job_id"]
        job = self.service.get_job(job_id)
        if job is None:
            raise BackendError(job_not_found(job_id))
        return job.model_dump()

    def _update_job(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        updates: dict[str, Any] = {key: args[key] for key in ("name", "description") if key in args}
        try:
            job = self.service.update_job(args["job_id"], updates)
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None
        return job.model_dump()

    def _delete_job(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import JobNotFoundError, job_not_found

        job_id = args["job_id"]
        try:
            self.service.delete_job(job_id)
        except JobNotFoundError:
            raise BackendError(job_not_found(job_id)) from None
        return job_id

    def _add_step(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            step = self.service.add_step(
                job_id=args["job_id"],
                name=args["name"],
                order=args["order"],
                stage=args.get("stage"),
                allow_empty_job_map=args.get("allow_empty_job_map", False),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None
        return step.model_dump()

    def _get_job_map(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import job_not_found

        job_id = args["job_id"]
        if self.service.get_job(job_id) is None:
            raise BackendError(job_not_found(job_id))
        kwargs: dict[str, Any] = {"job_id": job_id}
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        return [step.model_dump() for step in self.service.get_job_map(**kwargs)]

    def _get_step(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import step_not_found

        step_id = args["step_id"]
        step = self.service.get_step(step_id)
        if step is None:
            raise BackendError(step_not_found(step_id))
        return step.model_dump()

    def _update_step(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import StepNotFoundError, step_not_found

        updates: dict[str, Any] = {key: args[key] for key in ("name", "order") if key in args}
        try:
            step = self.service.update_step(args["step_id"], updates)
        except StepNotFoundError:
            raise BackendError(step_not_found(args["step_id"])) from None
        return step.model_dump()

    def _delete_step(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import StepNotFoundError, step_not_found

        step_id = args["step_id"]
        try:
            self.service.delete_step(step_id)
        except StepNotFoundError:
            raise BackendError(step_not_found(step_id)) from None
        return step_id

    def _add_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            ClaimCheckError,
            JobNotFoundError,
            SnapshotNoteError,
            StepNotFoundError,
            ValueOutOfRangeError,
            job_not_found,
            step_not_found,
        )
        from agentic_odi_core.errors import ValidationError as OdiValidationError
        from pydantic import ValidationError

        step_id = args.get("step_id")
        claim_check = args.get("claim_check")
        try:
            outcome = self.service.add_outcome(
                job_id=args["job_id"],
                statement=args["statement"],
                importance=_score(args, "importance"),
                satisfaction=_score(args, "satisfaction"),
                step_id=step_id,
                importance_n=args.get("importance_n"),
                satisfaction_n=args.get("satisfaction_n"),
                score_method=args.get("score_method", "estimate"),
                at=args.get("at"),
                note=args.get("note"),
                claim_check=claim_check,
                objectives=args.get("objectives"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None
        except StepNotFoundError:
            raise BackendError(step_not_found(step_id)) from None
        except SnapshotNoteError as exc:
            raise BackendError(str(exc)) from None
        except ValueOutOfRangeError as exc:
            raise BackendError(
                _SAMPLE_METHOD_ERROR if "estimate" in str(exc) else _VALUE_RANGE_ERROR
            ) from exc
        except OdiValidationError as exc:
            raise BackendError(
                _SAMPLE_METHOD_ERROR if "estimate" in str(exc) else str(exc)
            ) from exc
        except ValidationError as exc:
            raise BackendError(
                _SAMPLE_METHOD_ERROR if "estimate" in str(exc) else str(exc)
            ) from exc
        except ClaimCheckError as exc:
            raise BackendError(str(exc)) from exc
        return outcome.model_dump()

    def _get_outcomes(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import job_not_found

        job_id = args["job_id"]
        if self.service.get_job(job_id) is None:
            raise BackendError(job_not_found(job_id))
        kwargs: dict[str, Any] = {"job_id": job_id, "step_id": args.get("step_id")}
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        if "sort" in args:
            kwargs["sort"] = args["sort"]
        try:
            outcomes = self.service.get_outcomes(**kwargs)
        except ValueError as exc:
            raise BackendError(str(exc)) from exc
        return [outcome.model_dump() for outcome in outcomes]

    def _get_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import outcome_not_found

        outcome_id = args["outcome_id"]
        outcome = self.service.get_outcome(outcome_id)
        if outcome is None:
            raise BackendError(outcome_not_found(outcome_id))
        return outcome.model_dump()

    def _update_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            OutcomeNotFoundError,
            SnapshotNoteError,
            ValueOutOfRangeError,
            outcome_not_found,
        )

        updates: dict[str, Any] = {
            key: args[key]
            for key in (
                "statement",
                "importance",
                "satisfaction",
                "step_id",
                "importance_n",
                "satisfaction_n",
                "score_method",
                "objectives",
            )
            if key in args
        }
        try:
            outcome = self.service.update_outcome(
                args["outcome_id"], updates, at=args.get("at"), note=args.get("note")
            )
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args["outcome_id"])) from None
        except SnapshotNoteError as exc:
            raise BackendError(str(exc)) from None
        except ValueOutOfRangeError as exc:
            raise BackendError(_VALUE_RANGE_ERROR) from exc
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return outcome.model_dump()

    def _set_outcome_value(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            OutcomeNotFoundError,
            ValueOutOfRangeError,
            outcome_not_found,
        )

        try:
            outcome = self.service.set_outcome_value(
                args["outcome_id"],
                args.get("estimate"),
                unit=args.get("unit"),
                basis=args.get("basis", "estimate"),
                n=args.get("n"),
                source=args.get("source"),
            )
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args["outcome_id"])) from None
        except ValueOutOfRangeError as exc:
            raise BackendError(_VALUE_RANGE_ERROR) from exc
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return outcome.model_dump()

    def _delete_outcome(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            self.service.delete_outcome(outcome_id)
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        return outcome_id

    def _add_customer_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import ValueOutOfRangeError
        from pydantic import ValidationError

        try:
            outcome = self.service.add_customer_outcome(
                job_id=args["job_id"],
                customer_value=args["customer_value"],
                business_value=args["business_value"],
                step_id=args.get("step_id"),
            )
        except ValidationError as exc:
            raise BackendError(_validation_message(exc)) from None
        except ValueOutOfRangeError as exc:
            raise BackendError(_VALUE_RANGE_ERROR) from exc
        return outcome.model_dump()

    def _get_customer_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import CustomerOutcomeNotFoundError, customer_outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            outcome = self.service.get_customer_outcome(outcome_id)
        except CustomerOutcomeNotFoundError:
            raise BackendError(customer_outcome_not_found(outcome_id)) from None
        return outcome.model_dump()

    def _list_customer_outcomes(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        kwargs: dict[str, Any] = {"job_id": args.get("job_id")}
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        outcomes = self.service.list_customer_outcomes(**kwargs)
        return [outcome.model_dump() for outcome in outcomes]

    def _update_customer_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            CustomerOutcome,
            CustomerOutcomeNotFoundError,
            customer_outcome_not_found,
        )
        from pydantic import ValidationError

        outcome_id = args["outcome_id"]
        try:
            existing = self.service.get_customer_outcome(outcome_id)
        except CustomerOutcomeNotFoundError:
            raise BackendError(customer_outcome_not_found(outcome_id)) from None

        customer_value = existing.customer_value.model_dump()
        for field in _CUSTOMER_VALUE_FIELDS:
            if field in args:
                customer_value[field] = args[field]
        business_value = existing.business_value.model_dump()
        for arg_key, field in _BUSINESS_VALUE_FIELDS.items():
            if arg_key in args:
                business_value[field] = args[arg_key]
        updates: dict[str, Any] = {
            "customer_value": customer_value,
            "business_value": business_value,
        }
        if "step_id" in args:
            updates["step_id"] = args["step_id"]

        candidate = existing.model_dump()
        candidate.update(updates)
        try:
            CustomerOutcome.model_validate(candidate)
        except ValidationError as exc:
            raise BackendError(_validation_message(exc)) from None

        outcome = self.service.update_customer_outcome(outcome_id, updates)
        return outcome.model_dump()

    def _delete_customer_outcome(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import CustomerOutcomeNotFoundError, customer_outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            self.service.delete_customer_outcome(outcome_id)
        except CustomerOutcomeNotFoundError:
            raise BackendError(customer_outcome_not_found(outcome_id)) from None
        return outcome_id

    def _add_alternative(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found
        from pydantic import ValidationError

        try:
            alternative = self.service.add_alternative(
                job_id=args["job_id"],
                name=args["name"],
                kind=args["kind"],
                notes=args.get("notes"),
                source_kind=args.get("source_kind", "manual"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return alternative.model_dump()

    def _get_alternative(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import AlternativeNotFoundError

        alternative_id = args["alternative_id"]
        try:
            alternative = self.service.get_alternative(alternative_id)
        except AlternativeNotFoundError:
            raise BackendError(f"alternative not found: {alternative_id}") from None
        return alternative.model_dump()

    def _list_alternatives(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        kwargs: dict[str, Any] = {"job_id": args.get("job_id")}
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        alternatives = self.service.list_alternatives(**kwargs)
        return [alternative.model_dump() for alternative in alternatives]

    def _delete_alternative(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import AlternativeNotFoundError

        alternative_id = args["alternative_id"]
        try:
            self.service.delete_alternative(alternative_id)
        except AlternativeNotFoundError:
            raise BackendError(f"alternative not found: {alternative_id}") from None
        return alternative_id

    def _link_alternative(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            AlternativeNotFoundError,
            OutcomeNotFoundError,
            outcome_not_found,
        )
        from pydantic import ValidationError

        try:
            link = self.service.link_alternative(
                outcome_id=args["outcome_id"],
                alternative_id=args["alternative_id"],
                adequacy=args["adequacy"],
                usage_n=args.get("usage_n"),
                note=args.get("note"),
            )
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args["outcome_id"])) from None
        except AlternativeNotFoundError:
            raise BackendError(f"alternative not found: {args['alternative_id']}") from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return link.model_dump()

    def _unlink_alternative(self, args: dict[str, Any]) -> dict[str, Any]:
        from pydantic import ValidationError

        try:
            self.service.unlink_alternative(args["outcome_id"], args["alternative_id"])
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return {"outcome_id": args["outcome_id"], "alternative_id": args["alternative_id"]}

    def _get_outcome_alternatives(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            pairs = self.service.outcome_alternatives(outcome_id)
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        return [
            {"alternative": alternative.model_dump(), "link": link.model_dump()}
            for alternative, link in pairs
        ]

    def _get_has_existing_solution(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            verdict = self.service.has_existing_solution(outcome_id)
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        return {"outcome_id": outcome_id, "existing_solution": verdict}

    def _add_solution(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.errors import NotFoundError, ValidationError

        try:
            solution = self.service.add_solution(
                title=args["title"],
                hypothesis=args["hypothesis"],
                outcome_ids=args["outcome_ids"],
                evidence_ids=args.get("evidence_ids", []),
                strategy_path=args.get("strategy_path"),
            )
        except NotFoundError as exc:
            raise BackendError(str(exc)) from exc
        except ValidationError as exc:
            raise BackendError(str(exc)) from exc
        return solution.model_dump(mode="json")

    def _list_alternative_links(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        job_id = args["job_id"]
        try:
            triples = self.service.job_outcome_alternatives(job_id)
        except JobNotFoundError:
            raise BackendError(job_not_found(job_id)) from None
        return [
            {
                "outcome_id": outcome_id,
                "alternative": alternative.model_dump(),
                "link": link.model_dump(),
            }
            for outcome_id, alternative, link in triples
        ]

    def _add_evidence(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            JobNotFoundError,
            OutcomeNotFoundError,
            StepNotFoundError,
            job_not_found,
            outcome_not_found,
            step_not_found,
        )

        try:
            evidence = self.service.add_evidence(
                source_name=args["source_name"],
                source_kind=args["source_kind"],
                name=args["name"],
                content=args["content"],
                item_type=args.get("item_type", "manual"),
                url=args.get("url"),
                raw=args.get("raw"),
                job_id=args.get("job_id"),
                step_id=args.get("step_id"),
                outcome_id=args.get("outcome_id"),
                impact=args.get("impact", "medium"),
                confidence=args.get("confidence", "claimed"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        except StepNotFoundError:
            raise BackendError(step_not_found(args.get("step_id"))) from None
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args.get("outcome_id"))) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return evidence.model_dump()

    def _get_evidence(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import evidence_not_found

        evidence_id = args["evidence_id"]
        evidence = self.service.get_evidence(evidence_id)
        if evidence is None:
            raise BackendError(
                evidence_not_found(
                    evidence_id,
                    "List the stored records with list_evidence() to find a valid id.",
                )
            )
        return evidence.model_dump()

    def _list_evidence(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        kwargs: dict[str, Any] = {
            "job_id": args.get("job_id"),
            "step_id": args.get("step_id"),
            "outcome_id": args.get("outcome_id"),
        }
        if "limit" in args:
            kwargs["limit"] = args["limit"]
        if "offset" in args:
            kwargs["offset"] = args["offset"]
        items = self.service.list_evidence(**kwargs)
        return [item.model_dump() for item in items]

    def _delete_evidence(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import EvidenceNotFoundError, evidence_not_found

        evidence_id = args["evidence_id"]
        try:
            self.service.delete_evidence(evidence_id)
        except EvidenceNotFoundError as exc:
            raise BackendError(evidence_not_found(evidence_id, exc.hint)) from None
        return evidence_id

    def _promote_evidence(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            EvidenceNotFoundError,
            JobNotFoundError,
            OutcomeNotFoundError,
            StepNotFoundError,
            ValueOutOfRangeError,
            evidence_not_found,
            job_not_found,
            outcome_not_found,
            step_not_found,
        )

        evidence_id = args["evidence_id"]
        try:
            artifact = self.service.promote_evidence(
                evidence_id,
                args["target"],
                job_id=args.get("job_id"),
                statement=args.get("statement"),
                name=args.get("name"),
                importance=args.get("importance"),
                satisfaction=args.get("satisfaction"),
                force=bool(args.get("force", False)),
            )
        except EvidenceNotFoundError as exc:
            raise BackendError(evidence_not_found(evidence_id, exc.hint)) from None
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        except StepNotFoundError:
            raise BackendError(step_not_found(args.get("step_id"))) from None
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args.get("outcome_id"))) from None
        except ValueOutOfRangeError as exc:
            raise BackendError(_VALUE_RANGE_ERROR) from exc
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return artifact.model_dump()

    def _propose_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import EvidenceNotFoundError, evidence_not_found

        evidence_id = args["evidence_id"]
        try:
            proposal = self.service.propose_outcome_from_evidence(evidence_id)
        except EvidenceNotFoundError as exc:
            raise BackendError(evidence_not_found(evidence_id, exc.hint)) from None
        return proposal.model_dump()

    def _list_proposals(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import ProposalStatus

        status = args.get("status")
        try:
            proposal_status = ProposalStatus(status) if status is not None else None
        except ValueError:
            raise BackendError(
                f"Invalid proposal status '{status}'. Use proposed, approved, rejected, or edited."
            ) from None
        proposals = self.service.list_proposals(status=proposal_status)
        return [proposal.model_dump() for proposal in proposals]

    def _approve_proposal(self, args: dict[str, Any]) -> dict[str, Any]:
        outcome = self.service.approve_proposal(
            args["proposal_id"],
            statement=args.get("statement"),
            importance=args.get("importance"),
            satisfaction=args.get("satisfaction"),
        )
        return outcome.model_dump()

    def _reject_proposal(self, args: dict[str, Any]) -> dict[str, Any]:
        proposal = self.service.reject_proposal(args["proposal_id"])
        return proposal.model_dump()

    def _schedule_work(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            work = self.service.schedule_work(
                name=args["name"],
                schedule_expression=args["schedule_expression"],
                agent_id=args.get("agent_id", "default-agent"),
                trigger_type=args.get("trigger_type", "oneshot"),
                payload=args.get("payload"),
                job_id=args.get("job_id"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return work.model_dump()

    def _get_scheduled_work(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import ScheduledWorkNotFoundError, scheduled_work_not_found

        work_id = args["work_id"]
        try:
            work = self.service.get_scheduled_work(work_id)
        except ScheduledWorkNotFoundError:
            raise BackendError(scheduled_work_not_found(work_id)) from None
        return work.model_dump()

    def _list_scheduled_work(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        items = self.service.list_scheduled_work(
            job_id=args.get("job_id"),
            status=args.get("status"),
        )
        return [item.model_dump() for item in items]

    def _cancel_scheduled_work(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import ScheduledWorkNotFoundError, scheduled_work_not_found

        work_id = args["work_id"]
        try:
            work = self.service.cancel_scheduled_work(work_id)
        except ScheduledWorkNotFoundError:
            raise BackendError(scheduled_work_not_found(work_id)) from None
        return work.model_dump()

    def _trigger_scheduled_work(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import ScheduledWorkNotFoundError, scheduled_work_not_found

        work_id = args["work_id"]
        try:
            work = self.service.trigger_scheduled_work(work_id)
        except ScheduledWorkNotFoundError:
            raise BackendError(scheduled_work_not_found(work_id)) from None
        return work.model_dump()

    def _get_odi_schema(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import odi_schema

        return odi_schema()

    def _add_interview(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            interview = self.service.add_interview(
                title=args["title"],
                participant_label=args["participant_label"],
                job_id=args.get("job_id"),
                participant_role=args.get("participant_role"),
                conducted_at=args.get("conducted_at"),
                source_kind=args.get("source_kind", "manual"),
                notes=args.get("notes"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        return interview.model_dump()

    def _get_interview(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import interview_not_found

        interview = self.service.get_interview(args["interview_id"])
        if interview is None:
            raise BackendError(interview_not_found(args["interview_id"]))
        return interview.model_dump()

    def _list_interviews(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        items = self.service.list_interviews(
            job_id=args.get("job_id"),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [item.model_dump() for item in items]

    def _delete_interview(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import InterviewNotFoundError, interview_not_found

        interview_id = args["interview_id"]
        try:
            self.service.delete_interview(interview_id)
        except InterviewNotFoundError:
            raise BackendError(interview_not_found(interview_id)) from None
        return interview_id

    def _add_quote(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import InterviewNotFoundError, interview_not_found

        try:
            quote = self.service.add_quote(
                interview_id=args["interview_id"],
                text=args["text"],
                speaker=args.get("speaker"),
                start_ms=args.get("start_ms"),
                end_ms=args.get("end_ms"),
            )
        except InterviewNotFoundError:
            raise BackendError(interview_not_found(args["interview_id"])) from None
        return quote.model_dump()

    def _list_quotes(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        items = self.service.list_quotes(args["interview_id"])
        return [item.model_dump() for item in items]

    def _import_transcript(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found
        from agentic_odi_core.transcript import TranscriptFormatError

        display = args.get("filename") or "stdin"
        try:
            interview, quotes = self.service.import_transcript(
                args["text"],
                title=args["title"],
                participant_label=args["participant_label"],
                filename=args.get("filename"),
                fmt=args.get("format"),
                job_id=args.get("job_id"),
                participant_role=args.get("participant_role"),
                conducted_at=args.get("conducted_at"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        except TranscriptFormatError as exc:
            raise BackendError(f"{display}: {exc}") from None
        except ValueError as exc:
            raise BackendError(f"{display}: {exc}") from None
        return {"interview": interview.model_dump(), "quote_count": len(quotes)}

    def _extract_candidates(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        if args.get("quote") is not None:
            return self._extract_spine_candidates(args)
        from agentic_odi_core import (
            InterviewNotFoundError,
            QuoteNotFoundError,
            interview_not_found,
            quote_not_found,
        )
        from agentic_odi_core.extraction import FixtureExtractor

        try:
            candidates = self.service.extract_candidates(
                args["quote_id"], FixtureExtractor(), args.get("stage_hint")
            )
        except QuoteNotFoundError:
            raise BackendError(quote_not_found(args["quote_id"])) from None
        except InterviewNotFoundError as exc:
            raise BackendError(interview_not_found(exc.interview_id)) from None
        return [candidate.model_dump(mode="json") for candidate in candidates]

    def _extract_spine_candidates(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        import asyncio

        from agentic_odi_core import ExtractionError, FixtureStatementExtractor, job_not_found
        from agentic_odi_core.spine_extraction import extract_candidates

        job_id = args["job_id"]
        if self.service.get_job(job_id) is None:
            raise BackendError(job_not_found(job_id)) from None
        try:
            candidates = asyncio.run(
                extract_candidates(
                    self.service.repo,
                    FixtureStatementExtractor(),
                    quote_id=args["quote_id"],
                    quote=args["quote"],
                    job_id=job_id,
                    job_name=args.get("job_name"),
                    stage_hint=args.get("stage_hint"),
                )
            )
        except (ExtractionError, ValueError) as exc:
            raise BackendError(str(exc)) from exc
        return [candidate.model_dump(mode="json") for candidate in candidates]

    def _get_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import candidate_not_found

        candidate = self.service.get_candidate(args["candidate_id"])
        if candidate is None:
            extracted = self.service.repo.get_extracted_candidate(args["candidate_id"])
            if extracted is None:
                raise BackendError(candidate_not_found(args["candidate_id"]))
            return extracted.model_dump(mode="json")
        return candidate.model_dump(mode="json")

    def _list_candidates(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import CandidateStatus

        raw_status = args.get("status")
        status = CandidateStatus(raw_status) if raw_status is not None else None
        if args.get("quote_id") is not None or args.get("job_id") is not None:
            extracted = self.service.repo.list_extracted_candidates(
                quote_id=args.get("quote_id"),
                job_id=args.get("job_id"),
                interview_id=args.get("interview_id"),
                status=status,
                limit=args.get("limit"),
                offset=args.get("offset", 0),
            )
            return [item.model_dump(mode="json") for item in extracted]
        items = self.service.list_candidates(
            interview_id=args.get("interview_id"),
            status=status,
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [item.model_dump(mode="json") for item in items]

    def _update_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import CandidateNotFoundError, CandidateStatus, candidate_not_found

        updates: dict[str, Any] = {}
        if args.get("status") is not None:
            updates["status"] = CandidateStatus(args["status"])
        if args.get("statement") is not None:
            updates["statement"] = args["statement"]
        if args.get("decision_reason") is not None:
            updates["decision_reason"] = args["decision_reason"]
        try:
            candidate = self.service.update_candidate(args["candidate_id"], updates)
        except CandidateNotFoundError:
            raise BackendError(candidate_not_found(args["candidate_id"])) from None
        return candidate.model_dump(mode="json")

    def _delete_candidate(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import CandidateNotFoundError, candidate_not_found

        try:
            self.service.delete_candidate(args["candidate_id"])
        except CandidateNotFoundError:
            raise BackendError(candidate_not_found(args["candidate_id"])) from None
        return args["candidate_id"]

    def _list_solutions(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        items = self.service.list_solutions(
            job_id=args.get("job_id"),
            status=args.get("status"),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [item.model_dump(mode="json") for item in items]

    def _update_solution(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import CandidateNotFoundError, candidate_not_found
        from agentic_odi_core.errors import ValidationError

        updates: dict[str, Any] = {}
        if args.get("status") is not None:
            updates["status"] = args["status"]
        try:
            solution = self.service.update_solution(args["solution_id"], updates)
        except CandidateNotFoundError:
            raise BackendError(candidate_not_found(args["solution_id"])) from None
        except ValidationError as exc:
            raise BackendError(f"Error: {exc}") from None
        return solution.model_dump(mode="json")

    def _evaluate_outcome(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import job_not_found
        from agentic_odi_core.evaluation import (
            evaluate_outcome_statement,
            statement_to_dict,
        )

        result = statement_to_dict(evaluate_outcome_statement(args["statement"]))
        job_id = args.get("job_id")
        if job_id is not None:
            if self.service.get_job(job_id) is None:
                raise BackendError(job_not_found(job_id)) from None
            result["job_id"] = job_id
            result["existing_outcomes"] = [
                {
                    "id": outcome.id,
                    "statement": outcome.statement,
                    "opportunity_score": outcome.opportunity_score,
                }
                for outcome in self.service.get_outcomes(job_id)
            ]
        return json.dumps(result)

    def _get_odi_framework_guidelines(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import ODI_FRAMEWORK_GUIDELINES

        return ODI_FRAMEWORK_GUIDELINES

    def _get_capabilities(self, args: dict[str, Any]) -> str:
        from agentic_odi_core import capability_summary

        return capability_summary()

    def _get_capabilities_manifest(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import capability_manifest

        return capability_manifest()

    def _get_health(self, args: dict[str, Any]) -> dict[str, Any]:
        if self.service.repo.health():
            return {"status": "ok", "store": "accessible"}
        return {"status": "degraded", "store": "locked"}

    def _compute_opportunity(self, args: dict[str, Any]) -> float:
        from agentic_odi_core import compute_opportunity_score

        importance = args["importance"]
        satisfaction = args["satisfaction"]
        if not (1.0 <= importance <= 10.0) or not (1.0 <= satisfaction <= 10.0):
            raise BackendError(_VALUE_RANGE_ERROR)
        return compute_opportunity_score(importance, satisfaction)

    def _compare_outcomes(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_ids = args["outcome_ids"]
        try:
            comparison = self.service.compare_outcomes(outcome_ids)
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.outcome_id)) from exc
        return {
            "columns": list(comparison.columns),
            "statements": list(comparison.statements),
            "rows": [
                {"metric": row.metric, "label": row.label, "cells": list(row.cells)}
                for row in comparison.rows
            ],
        }

    def _get_roadmap(self, args: dict[str, Any]) -> dict[str, Any]:
        from datetime import date as _date

        from agentic_odi_core import JobNotFoundError, job_not_found

        pinned: _date | None = None
        if args.get("today"):
            try:
                pinned = _date.fromisoformat(str(args["today"]))
            except ValueError as exc:
                raise BackendError(f"today must be an ISO-8601 date: {args['today']}") from exc
        try:
            roadmap = self.service.build_roadmap(
                args["job_id"], horizon=int(args.get("horizon", 4)), today=pinned
            )
        except JobNotFoundError as exc:
            raise BackendError(job_not_found(exc.job_id)) from exc
        return {
            "entries": [
                {
                    "period": entry.period,
                    "outcome_id": entry.outcome_id,
                    "statement": entry.statement,
                    "decision_id": entry.decision_id,
                    "baseline": entry.baseline,
                    "target": entry.target,
                }
                for entry in roadmap.entries
            ],
            "undecided_count": roadmap.undecided_count,
            "horizon_excluded_count": roadmap.horizon_excluded_count,
            "superseded_excluded_count": roadmap.superseded_excluded_count,
            "horizon": roadmap.horizon,
            "exclusion_note": roadmap.exclusion_note(),
        }

    def _record_decision(self, args: dict[str, Any]) -> dict[str, Any]:
        # One tool name, two decision shapes: a spine subject decision
        # (subject_id/choice) or a job decision (job_id/chosen_outcome_ids).
        # Dispatch on the shape the caller supplied.
        if "subject_id" in args:
            from agentic_odi_core import outcome_not_found
            from agentic_odi_core.spine_stages import SpineStageError, StoreDecisionRecorder

            subject_id = args["subject_id"]
            try:
                decision = StoreDecisionRecorder(self.service.repo).record(
                    subject_id=subject_id,
                    choice=args["choice"],
                    rationale=args["rationale"],
                )
            except SpineStageError:
                raise BackendError(outcome_not_found(subject_id)) from None
            return {
                "id": decision.id,
                "subject_id": decision.subject_id,
                "choice": decision.choice,
                "rationale": decision.rationale,
                "decided_at": decision.decided_at,
            }
        from agentic_odi_core import (
            DecisionNotFoundError,
            JobNotFoundError,
            OutcomeNotFoundError,
            Rejection,
            job_not_found,
            outcome_not_found,
        )

        rejections = [
            Rejection(outcome_id=str(item["outcome_id"]), reason=str(item.get("reason", "")))
            for item in args.get("rejected") or []
        ]
        try:
            recorded = self.service.record_decision(
                job_id=args["job_id"],
                chosen_outcome_ids=args["chosen_outcome_ids"],
                rationale=args["rationale"],
                decided_by=args["decided_by"],
                decided_at=args["decided_at"],
                rejected=rejections,
                confidence=args.get("confidence", "medium"),
                supersedes=args.get("supersedes"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.outcome_id)) from None
        except DecisionNotFoundError:
            raise BackendError(f"decision not found: {args.get('supersedes')}") from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return recorded.model_dump(mode="json")

    def _get_decision(self, args: dict[str, Any]) -> dict[str, Any]:
        decision = self.service.get_decision(args["decision_id"])
        if decision is None:
            raise BackendError(f"decision not found: {args['decision_id']}")
        return decision.model_dump(mode="json")

    def _list_decisions(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import job_not_found

        job_id = args["job_id"]
        if self.service.get_job(job_id) is None:
            raise BackendError(job_not_found(job_id))
        decisions = self.service.list_decisions(
            job_id, limit=args.get("limit"), offset=args.get("offset", 0)
        )
        return [d.model_dump(mode="json") for d in decisions]

    def _review_decision(self, args: dict[str, Any]) -> dict[str, Any]:
        from datetime import date as _date

        from agentic_odi_core import DecisionNotFoundError

        try:
            today = _date.fromisoformat(str(args["today"]))
        except (KeyError, ValueError) as exc:
            raise BackendError("today must be an ISO-8601 date") from exc
        try:
            review = self.service.review_decision(args["decision_id"], today=today)
        except DecisionNotFoundError:
            raise BackendError(f"decision not found: {args['decision_id']}") from None
        return {
            "decision_id": review.decision_id,
            "job_id": review.job_id,
            "decided_at": review.decided_at,
            "days_elapsed": review.days_elapsed,
            "stale": review.stale,
            "summary": review.summary(),
            "outcomes": [
                {
                    "outcome_id": o.outcome_id,
                    "statement": o.statement,
                    "state": o.state,
                    "satisfaction_change": o.satisfaction_change,
                    "importance_change": o.importance_change,
                    "opportunity_change": o.opportunity_change,
                }
                for o in review.outcomes
            ],
        }

    def _render_memo(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import MemoDecisionNotFoundError, render_memo

        try:
            memo = self.service.build_memo(args["decision_id"])
        except MemoDecisionNotFoundError:
            raise BackendError(f"decision not found: {args['decision_id']}") from None
        return {"decision_id": memo.decision_id, "markdown": render_memo(memo)}

    def _render_stakeholder_message(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import MemoDecisionNotFoundError, MessageBudgetError

        try:
            message = self.service.build_stakeholder_message(
                args["decision_id"],
                channel=args.get("channel", "slack"),
                link=args.get("link"),
            )
        except MemoDecisionNotFoundError:
            raise BackendError(f"decision not found: {args['decision_id']}") from None
        except MessageBudgetError as exc:
            raise BackendError(str(exc)) from None
        return {
            "decision_id": args["decision_id"],
            "channel": message.channel,
            "subject": message.subject,
            "body": message.body,
            "word_count": message.word_count,
            "dropped": list(message.dropped),
        }

    def _get_outcome_history(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import outcome_not_found

        outcome_id = args["outcome_id"]
        if self.service.get_outcome(outcome_id) is None:
            raise BackendError(outcome_not_found(outcome_id))
        return [s.model_dump(mode="json") for s in self.service.list_score_snapshots(outcome_id)]

    def _get_outcome_delta(self, args: dict[str, Any]) -> dict[str, Any] | None:
        from agentic_odi_core import outcome_not_found
        from agentic_odi_core.errors import ValidationError

        outcome_id = args["outcome_id"]
        if self.service.get_outcome(outcome_id) is None:
            raise BackendError(outcome_not_found(outcome_id))
        if not self.service.list_score_snapshots(outcome_id):
            return None
        try:
            delta = self.service.get_outcome_delta(outcome_id, args.get("since"))
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return {
            "outcome_id": delta.outcome_id,
            "importance": delta.importance,
            "satisfaction": delta.satisfaction,
            "opportunity": delta.opportunity,
            "direction": delta.direction,
        }

    def _record_bet(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            DecisionNotFoundError,
            OutcomeNotFoundError,
            outcome_not_found,
        )

        try:
            bet = self.service.record_bet(
                decision_id=args["decision_id"],
                outcome_id=args["outcome_id"],
                hypothesis=args["hypothesis"],
                target=float(args["target"]),
                measure_by=args["measure_by"],
                baseline=args.get("baseline"),
            )
        except DecisionNotFoundError:
            raise BackendError(f"decision not found: {args['decision_id']}") from None
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.outcome_id)) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return bet.model_dump(mode="json")

    def _get_bet(self, args: dict[str, Any]) -> dict[str, Any]:
        bet = self.service.get_bet(args["bet_id"])
        if bet is None:
            raise BackendError(f"bet not found: {args['bet_id']}")
        return bet.model_dump(mode="json")

    def _list_bets(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        bets = self.service.list_bets(
            job_id=args.get("job_id"),
            decision_id=args.get("decision_id"),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [b.model_dump(mode="json") for b in bets]

    def _advance_bet(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import BetNotFoundError

        try:
            bet = self.service.advance_bet(args["bet_id"], args["status"], at=args.get("at"))
        except BetNotFoundError:
            raise BackendError(f"bet not found: {args['bet_id']}") from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return bet.model_dump(mode="json")

    def _add_disproof(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import BetNotFoundError

        condition: dict[str, Any] = {
            key: args[key]
            for key in ("metric", "operator", "threshold", "by_date", "rationale")
            if key in args
        }
        try:
            bet = self.service.add_disproof(args["bet_id"], condition, index=args.get("index"))
        except BetNotFoundError:
            raise BackendError(f"bet not found: {args['bet_id']}") from None
        return bet.model_dump(mode="json")

    def _remove_disproof(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import BetNotFoundError

        try:
            bet = self.service.remove_disproof(args["bet_id"], int(args["index"]))
        except BetNotFoundError:
            raise BackendError(f"bet not found: {args['bet_id']}") from None
        return bet.model_dump(mode="json")

    def _evaluate_disproof(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import BetNotFoundError

        try:
            return self.service.evaluate_disproof(args["bet_id"])
        except BetNotFoundError:
            raise BackendError(f"bet not found: {args['bet_id']}") from None

    def _measure_bet(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import BetNotFoundError

        try:
            return self.service.measure_bet(args["bet_id"])
        except BetNotFoundError:
            raise BackendError(f"bet not found: {args['bet_id']}") from None

    def _add_segment(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            JobNotFoundError,
            OutcomeNotFoundError,
            job_not_found,
            outcome_not_found,
        )

        try:
            segment = self.service.add_segment(
                job_id=args["job_id"],
                name=args["name"],
                criterion=args["criterion"],
                outcome_ids=list(args["outcome_ids"]),
                notes=args.get("notes"),
                origin=args.get("origin", "manual"),
            )
        except JobNotFoundError as exc:
            raise BackendError(job_not_found(exc.resource_id)) from None
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.outcome_id)) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return segment.model_dump(mode="json")

    def _get_segment(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import segment_not_found

        segment = self.service.get_segment(args["segment_id"])
        if segment is None:
            raise BackendError(segment_not_found(args["segment_id"]))
        return segment.model_dump(mode="json")

    def _list_segments(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        segments = self.service.list_segments(
            job_id=args.get("job_id"),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [s.model_dump(mode="json") for s in segments]

    def _delete_segment(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import SegmentNotFoundError, segment_not_found

        try:
            self.service.delete_segment(args["segment_id"])
        except SegmentNotFoundError:
            raise BackendError(segment_not_found(args["segment_id"])) from None
        return {"deleted": args["segment_id"]}

    def _suggest_segments(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            result = self.service.suggest_segments(args["job_id"])
        except JobNotFoundError as exc:
            raise BackendError(job_not_found(exc.resource_id)) from None
        return {
            "candidates": [
                {
                    "name": c.name,
                    "members": list(c.members),
                    "rationale": c.rationale,
                    "evidence_count": c.evidence_count,
                    "segment": c.segment,
                    "decile": c.decile,
                    "fingerprint": c.fingerprint,
                }
                for c in result.candidates
            ],
            "reason": result.reason,
        }

    def _accept_segment_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            segment = self.service.accept_segment_candidate(
                job_id=args["job_id"],
                fingerprint=args["fingerprint"],
                name=args.get("name"),
                criterion=args.get("criterion"),
            )
        except JobNotFoundError as exc:
            raise BackendError(job_not_found(exc.resource_id)) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return segment.model_dump(mode="json")

    def _get_segment_profile(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import SegmentNotFoundError, segment_not_found

        try:
            profile = self.service.segment_profile(args["segment_id"])
        except SegmentNotFoundError:
            raise BackendError(segment_not_found(args["segment_id"])) from None
        return {
            "segment_id": profile.segment_id,
            "segment_name": profile.segment_name,
            "total_members": profile.total_members,
            "measured_count": profile.measured_count,
            "unscored_count": profile.unscored_count,
            "missing_count": profile.missing_count,
            "underserved_count": profile.underserved_count,
            "appropriate_count": profile.appropriate_count,
            "overserved_count": profile.overserved_count,
            "top_underserved": [
                {
                    "outcome_id": e.outcome_id,
                    "statement": e.statement,
                    "score": e.score,
                    "band": e.band,
                }
                for e in profile.top_underserved
            ],
            "top_overserved": [
                {
                    "outcome_id": e.outcome_id,
                    "statement": e.statement,
                    "score": e.score,
                    "band": e.band,
                }
                for e in profile.top_overserved
            ],
            "measured_ratio": profile.measured_ratio,
            "gaps": list(profile.gaps),
        }

    def _choose_strategy(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import SegmentNotFoundError, segment_not_found

        try:
            strategy = self.service.choose_strategy(
                segment_id=args["segment_id"],
                kind=args["kind"],
                rationale=args["rationale"],
                expected_effect=args["expected_effect"],
                chosen_at=args.get("chosen_at"),
                rejected=args.get("rejected"),
            )
        except SegmentNotFoundError:
            raise BackendError(segment_not_found(args["segment_id"])) from None
        except ValueError as exc:
            raise BackendError(str(exc)) from None
        return strategy.model_dump(mode="json")

    def _list_strategies(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        strategies = self.service.list_strategies(
            segment_id=args.get("segment_id"),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )
        return [s.model_dump(mode="json") for s in strategies]

    def _accept_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import CandidateNotFoundError, candidate_not_found

        try:
            candidate, outcome, evidence = self.service.accept_candidate(
                args["candidate_id"],
                importance=args["importance"],
                satisfaction=args["satisfaction"],
                statement=args.get("statement"),
                step_id=args.get("step_id"),
            )
        except CandidateNotFoundError:
            # The spine extractor stores extracted candidates, a second
            # candidate system; accept through the review functions instead
            # of reporting a candidate the store plainly holds.
            from agentic_odi_core.review import accept_candidate as _review_accept

            try:
                outcome = _review_accept(
                    self.service,
                    self.service.repo,
                    args["candidate_id"],
                    statement=args.get("statement"),
                    importance=float(args["importance"]),
                    satisfaction=float(args["satisfaction"]),
                    step_id=args.get("step_id"),
                )
            except CandidateNotFoundError:
                raise BackendError(candidate_not_found(args["candidate_id"])) from None
            extracted = self.service.repo.get_extracted_candidate(args["candidate_id"])
            evidence_list = self.service.list_evidence(outcome_id=outcome.id)
            return {
                "candidate": extracted.model_dump(mode="json") if extracted else None,
                "outcome": outcome.model_dump(mode="json"),
                "evidence": evidence_list[0].model_dump(mode="json") if evidence_list else {},
            }
        return {
            "candidate": candidate.model_dump(mode="json"),
            "outcome": outcome.model_dump(mode="json"),
            "evidence": evidence.model_dump(mode="json"),
        }

    def _reject_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import CandidateNotFoundError, candidate_not_found

        try:
            candidate = self.service.reject_candidate(args["candidate_id"], reason=args["reason"])
        except CandidateNotFoundError:
            from agentic_odi_core.review import reject_candidate as _review_reject

            try:
                extracted = _review_reject(
                    self.service.repo, args["candidate_id"], reason=args["reason"]
                )
            except CandidateNotFoundError:
                raise BackendError(candidate_not_found(args["candidate_id"])) from None
            return extracted.model_dump(mode="json")
        return candidate.model_dump(mode="json")

    def _merge_candidate(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            CandidateAlreadyDecidedError,
            CandidateNotFoundError,
            OutcomeNotFoundError,
            outcome_not_found,
        )
        from agentic_odi_core.errors import ValidationError
        from agentic_odi_core.review import merge_candidate

        candidate_id = args["candidate_id"]
        merged_into = args["merged_into"]
        try:
            candidate = merge_candidate(self.service.repo, candidate_id, merged_into=merged_into)
        except CandidateNotFoundError:
            raise BackendError(f"Candidate with ID {candidate_id} not found.") from None
        except CandidateAlreadyDecidedError as exc:
            raise BackendError(str(exc)) from exc
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(merged_into)) from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from exc
        return candidate.model_dump(mode="json")

    def _suggest_duplicate_candidates(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.similarity import DUPLICATE_THRESHOLD

        threshold = args.get("threshold")
        try:
            groups = self.service.suggest_duplicate_groups(
                args.get("interview_id"),
                DUPLICATE_THRESHOLD if threshold is None else float(threshold),
            )
        except ValueError as exc:
            raise BackendError(str(exc)) from exc
        return {"groups": groups}

    def _merge_candidates(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import (
            CandidateNotFoundError,
            InterviewNotFoundError,
            OutcomeNotFoundError,
            QuoteNotFoundError,
            candidate_not_found,
            outcome_not_found,
            quote_not_found,
        )
        from agentic_odi_core.errors import ValidationError

        target_id = args["target_id"]
        try:
            outcome, evidence, merged = self.service.merge_candidates(
                target_id, list(args["merged_ids"])
            )
        except CandidateNotFoundError as exc:
            raise BackendError(candidate_not_found(exc.resource_id)) from None
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(target_id)) from None
        except QuoteNotFoundError as exc:
            raise BackendError(quote_not_found(exc.resource_id)) from None
        except InterviewNotFoundError as exc:
            raise BackendError(f"Interview with ID {exc.interview_id} not found.") from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from exc
        return {
            "outcome": outcome.model_dump(mode="json"),
            "evidence": [item.model_dump(mode="json") for item in evidence],
            "merged": [item.model_dump(mode="json") for item in merged],
        }

    def _get_outcome_score(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import outcome_not_found
        from agentic_odi_core.spine_stages import SpineStageError, StoreScoreSampler

        outcome_id = args["outcome_id"]
        try:
            sample = StoreScoreSampler(self.service.repo).sample(outcome_id)
        except SpineStageError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        return {
            "outcome_id": sample.outcome_id,
            "importance": sample.importance,
            "satisfaction": sample.satisfaction,
            "opportunity_score": sample.opportunity_score,
            "sample_size": sample.sample_size,
        }

    def _get_brief(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import outcome_not_found
        from agentic_odi_core.spine_stages import SpineStageError, StoreBriefRenderer

        subject_id = args["subject_id"]
        try:
            brief = StoreBriefRenderer(self.service.repo).render(subject_id)
        except SpineStageError:
            raise BackendError(outcome_not_found(subject_id)) from None
        return {
            "subject_id": brief.subject_id,
            "headline": brief.headline,
            "figures": [
                {"name": figure.name, "value": figure.value, "basis": figure.basis}
                for figure in brief.figures
            ],
        }

    def _track_bet(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.spine_stages import SpineStageError, StoreBetTracker

        decision_id = args["decision_id"]
        try:
            bet = StoreBetTracker(self.service.repo).track(
                decision_id=decision_id,
                statement=args["statement"],
                metric=args["metric"],
            )
        except SpineStageError:
            raise BackendError(f"Decision with ID {decision_id} not found.") from None
        return {
            "id": bet.id,
            "decision_id": bet.decision_id,
            "statement": bet.statement,
            "metric": bet.metric,
            "baseline": bet.baseline,
        }

    def _get_measurement(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.spine_stages import SpineStageError, StoreMeasurementReader

        bet_id = args["bet_id"]
        try:
            measurement = StoreMeasurementReader(self.service.repo).measure(bet_id)
        except SpineStageError:
            raise BackendError(f"Bet with ID {bet_id} not found.") from None
        return {
            "bet_id": measurement.bet_id,
            "metric": measurement.metric,
            "value": measurement.value,
            "observed_at": measurement.observed_at,
        }

    def _explain_opportunity(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import explain_opportunity_score

        importance = args["importance"]
        satisfaction = args["satisfaction"]
        if not (1.0 <= importance <= 10.0) or not (1.0 <= satisfaction <= 10.0):
            raise BackendError(_VALUE_RANGE_ERROR)
        return explain_opportunity_score(importance, satisfaction)

    def _list_signals(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        signals = self.service.list_signals(
            unread_only=bool(args.get("unread_only", False)),
            limit=int(args.get("limit", 50)),
            subject_kind=args.get("subject_kind"),
            subject_ids=args.get("subject_ids"),
        )
        return [signal.model_dump(mode="json") for signal in signals]

    def _mark_signal_read(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import SignalNotFoundError

        signal_id = args["signal_id"]
        try:
            signal = self.service.mark_signal_read(signal_id)
        except SignalNotFoundError:
            raise BackendError(f"signal not found: {signal_id}") from None
        return signal.model_dump(mode="json")

    def _dismiss_signal(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import SignalNotFoundError

        signal_id = args["signal_id"]
        try:
            signal = self.service.dismiss_signal(signal_id)
        except SignalNotFoundError:
            raise BackendError(f"signal not found: {signal_id}") from None
        return signal.model_dump(mode="json")

    def _segment_market(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        job_id = args.get("job_id")
        try:
            segments = self.service.segment_market(job_id=job_id, people=args.get("people"))
        except JobNotFoundError:
            raise BackendError(job_not_found(job_id or "")) from None
        return [segment.model_dump(mode="json") for segment in segments]

    def _get_segments(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        segments = self.service.list_segments(job_id=args.get("job_id"))
        return [segment.model_dump(mode="json") for segment in segments]

    def _open_study(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, OdiError, job_not_found

        try:
            study = self.service.open_study(
                job_id=args["job_id"],
                name=args["name"],
                wave=int(args["wave"]),
                method_notes=args.get("method_notes"),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(args.get("job_id") or "")) from None
        except OdiError as exc:
            raise BackendError(str(exc)) from None
        return study.model_dump(mode="json")

    def _list_studies(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        studies = self.service.list_studies(job_id=args.get("job_id"))
        return [study.model_dump(mode="json") for study in studies]

    def _list_study_usage(self, args: dict[str, Any]) -> dict[str, Any]:
        study_id = args["study_id"]
        self.service.get_study(study_id)
        records = self.service.list_study_usage(study_id)
        return {
            "records": [usage.model_dump(mode="json") for usage in records],
            "totals": self.service.study_usage_totals(study_id),
        }

    def _add_theme(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        job_id = args.get("job_id")
        try:
            theme = self.service.add_theme(
                name=args["name"],
                job_id=job_id,
                parent_id=args.get("parent_id"),
                description=args.get("description"),
                ordinal=args.get("ordinal", 0),
            )
        except JobNotFoundError:
            raise BackendError(job_not_found(job_id or "")) from None
        return theme.model_dump(mode="json")

    def _rename_theme(self, args: dict[str, Any]) -> dict[str, Any]:
        theme = self.service.rename_theme(
            args["theme_id"],
            name=args.get("name"),
            description=args.get("description"),
            ordinal=args.get("ordinal"),
            parent_id=args.get("parent_id"),
        )
        return theme.model_dump(mode="json")

    def _delete_theme(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.service.delete_theme(args["theme_id"])

    def _list_themes(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        themes = self.service.list_themes(job_id=args.get("job_id"))
        return [theme.model_dump(mode="json") for theme in themes]

    def _get_theme_rollup(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.service.theme_rollup(args["theme_id"]).as_dict()

    def _list_theme_rollups(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        rollups = self.service.list_theme_rollups(job_id=args.get("job_id"))
        return [rollup.as_dict() for rollup in rollups]

    def _assign_theme(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        outcomes = self.service.assign_theme(args["outcome_ids"], args["theme_id"])
        return [outcome.model_dump(mode="json") for outcome in outcomes]

    def _unassign_theme(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        outcomes = self.service.unassign_theme(args["outcome_ids"], args["theme_id"])
        return [outcome.model_dump(mode="json") for outcome in outcomes]

    def _search_outcomes(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.service.search_outcomes(
            text=args.get("text"),
            stage=args.get("stage"),
            theme_ids=args.get("theme_ids"),
            confidence=args.get("confidence"),
            tags=args.get("tags"),
            min_score=args.get("min_score"),
            max_score=args.get("max_score"),
            job_id=args.get("job_id"),
            sort=args.get("sort", "opportunity_score"),
            include_children=bool(args.get("include_children", False)),
            limit=args.get("limit"),
            offset=args.get("offset", 0),
        )

    def _get_strategy(self, args: dict[str, Any]) -> dict[str, Any] | None:
        from agentic_odi_core import strategy_not_found

        strategy_id = args.get("strategy_id")
        if strategy_id:
            strategy = self.service.get_strategy(strategy_id)
            if strategy is None:
                raise BackendError(strategy_not_found(strategy_id))
            return strategy.model_dump(mode="json")
        strategy = self.service.get_strategy()
        return None if strategy is None else strategy.model_dump(mode="json")

    def _propose_strategy(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        job_id = args.get("job_id")
        try:
            strategy = self.service.propose_strategy(job_id=job_id)
        except JobNotFoundError:
            raise BackendError(job_not_found(job_id or "")) from None
        return strategy.model_dump(mode="json")

    def _link_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found
        from agentic_odi_core.errors import ValidationError

        try:
            outcome = self.service.link_outcome(args["outcome_id"], args["field"], args["text"])
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args["outcome_id"])) from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return outcome.model_dump(mode="json")

    def _unlink_outcome(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        try:
            outcome = self.service.unlink_outcome(args["outcome_id"], args["field"], args["key"])
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(args["outcome_id"])) from None
        return outcome.model_dump(mode="json")

    def _get_outcome_alignments(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        return self.service.list_alignments(args.get("outcome_id"))

    def _get_traceability_report(self, args: dict[str, Any]) -> dict[str, Any]:
        return self.service.traceability_report().as_dict()

    def _links_add(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.models import Link

        link = Link(
            source_type=args["source_type"],
            source_id=args["source_id"],
            target_type=args["target_type"],
            target_id=args["target_id"],
            relationship_type=args["relationship_type"],
            external_system=args.get("external_system"),
            external_id=args.get("external_id"),
            preview=args.get("preview"),
        )
        created = self.service.add_link(link)
        return created.model_dump(mode="json")

    def _links_list(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        kwargs: dict[str, Any] = {}
        for key in (
            "source_type",
            "source_id",
            "target_type",
            "target_id",
            "relationship_type",
            "limit",
            "offset",
        ):
            if key in args:
                kwargs[key] = args[key]
        links = self.service.list_links(**kwargs)
        return [link.model_dump(mode="json") for link in links]

    def _links_remove(self, args: dict[str, Any]) -> bool:
        return self.service.remove_link(args["link_id"])

    def _links_traverse(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        raise NotImplementedError("links_traverse is not yet implemented")

    def _links_suggest(self, args: dict[str, Any]) -> list[dict[str, Any]]:
        raise NotImplementedError("links_suggest is not yet implemented")

    def _get_outcome_interval(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            provenance = self.service.get_outcome_interval(outcome_id)
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        if provenance is None:
            return {"outcome_id": outcome_id, "band": None}
        return {
            "outcome_id": provenance.outcome_id,
            "band": {
                "low": provenance.low,
                "high": provenance.high,
                "n": provenance.n,
                "confidence_level": provenance.confidence_level,
                "seed": provenance.seed,
                "method": provenance.method,
                "computed_at": provenance.computed_at,
                "stale": provenance.stale,
            },
        }

    def _get_outcome_inputs(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found

        outcome_id = args["outcome_id"]
        try:
            inputs = self.service.get_outcome_inputs(outcome_id)
        except OutcomeNotFoundError:
            raise BackendError(outcome_not_found(outcome_id)) from None
        if inputs is None:
            return {"outcome_id": outcome_id, "inputs": None}
        return {
            "outcome_id": outcome_id,
            "inputs": [
                {
                    "respondent_id": item.respondent_id,
                    "importance": item.importance,
                    "satisfaction": item.satisfaction,
                }
                for item in inputs
            ],
        }

    def _import_survey(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found
        from agentic_odi_core.errors import ValidationError

        try:
            updated = self.service.import_survey(args["rows"])
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.resource_id)) from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return {outcome_id: outcome.model_dump() for outcome_id, outcome in updated.items()}

    def _get_survey_import_plan(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core.errors import ValidationError

        try:
            plan = self.service.get_survey_import_plan(
                args["rows"], confirmed_matches=args.get("confirmed_matches")
            )
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return _serialize_plan(plan)

    def _commit_survey_import(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import OutcomeNotFoundError, outcome_not_found
        from agentic_odi_core.errors import ValidationError

        try:
            updated = self.service.commit_survey_import(
                args["rows"], confirmed_matches=args.get("confirmed_matches")
            )
        except OutcomeNotFoundError as exc:
            raise BackendError(outcome_not_found(exc.resource_id)) from None
        except ValidationError as exc:
            raise BackendError(str(exc)) from None
        return {outcome_id: outcome.model_dump() for outcome_id, outcome in updated.items()}

    def _rank_outcomes(self, args: dict[str, Any]) -> dict[str, Any]:
        from agentic_odi_core import JobNotFoundError, job_not_found

        try:
            return self.service.rank_outcomes_for_job(args["job_id"])
        except JobNotFoundError:
            raise BackendError(job_not_found(args["job_id"])) from None


_LOCAL_HANDLERS = {
    "add_job": LocalBackend._add_job,
    "get_jobs": LocalBackend._get_jobs,
    "get_job": LocalBackend._get_job,
    "update_job": LocalBackend._update_job,
    "delete_job": LocalBackend._delete_job,
    "add_step": LocalBackend._add_step,
    "get_job_map": LocalBackend._get_job_map,
    "get_step": LocalBackend._get_step,
    "update_step": LocalBackend._update_step,
    "delete_step": LocalBackend._delete_step,
    "add_outcome": LocalBackend._add_outcome,
    "get_outcomes": LocalBackend._get_outcomes,
    "get_outcome": LocalBackend._get_outcome,
    "update_outcome": LocalBackend._update_outcome,
    "delete_outcome": LocalBackend._delete_outcome,
    "add_customer_outcome": LocalBackend._add_customer_outcome,
    "get_customer_outcome": LocalBackend._get_customer_outcome,
    "list_customer_outcomes": LocalBackend._list_customer_outcomes,
    "update_customer_outcome": LocalBackend._update_customer_outcome,
    "delete_customer_outcome": LocalBackend._delete_customer_outcome,
    "add_alternative": LocalBackend._add_alternative,
    "get_alternative": LocalBackend._get_alternative,
    "list_alternatives": LocalBackend._list_alternatives,
    "delete_alternative": LocalBackend._delete_alternative,
    "link_alternative": LocalBackend._link_alternative,
    "unlink_alternative": LocalBackend._unlink_alternative,
    "get_outcome_alternatives": LocalBackend._get_outcome_alternatives,
    "get_has_existing_solution": LocalBackend._get_has_existing_solution,
    "add_solution": LocalBackend._add_solution,
    "list_alternative_links": LocalBackend._list_alternative_links,
    "add_evidence": LocalBackend._add_evidence,
    "get_evidence": LocalBackend._get_evidence,
    "list_evidence": LocalBackend._list_evidence,
    "delete_evidence": LocalBackend._delete_evidence,
    "add_interview": LocalBackend._add_interview,
    "get_interview": LocalBackend._get_interview,
    "list_interviews": LocalBackend._list_interviews,
    "delete_interview": LocalBackend._delete_interview,
    "add_quote": LocalBackend._add_quote,
    "list_quotes": LocalBackend._list_quotes,
    "import_transcript": LocalBackend._import_transcript,
    "extract_candidates": LocalBackend._extract_candidates,
    "get_candidate": LocalBackend._get_candidate,
    "list_candidates": LocalBackend._list_candidates,
    "update_candidate": LocalBackend._update_candidate,
    "delete_candidate": LocalBackend._delete_candidate,
    "list_solutions": LocalBackend._list_solutions,
    "update_solution": LocalBackend._update_solution,
    "promote_evidence": LocalBackend._promote_evidence,
    "propose_outcome": LocalBackend._propose_outcome,
    "list_proposals": LocalBackend._list_proposals,
    "approve_proposal": LocalBackend._approve_proposal,
    "reject_proposal": LocalBackend._reject_proposal,
    "schedule_work": LocalBackend._schedule_work,
    "get_scheduled_work": LocalBackend._get_scheduled_work,
    "list_scheduled_work": LocalBackend._list_scheduled_work,
    "cancel_scheduled_work": LocalBackend._cancel_scheduled_work,
    "trigger_scheduled_work": LocalBackend._trigger_scheduled_work,
    "get_odi_schema": LocalBackend._get_odi_schema,
    "compute_opportunity": LocalBackend._compute_opportunity,
    "explain_opportunity": LocalBackend._explain_opportunity,
    "evaluate_outcome": LocalBackend._evaluate_outcome,
    "compare_outcomes": LocalBackend._compare_outcomes,
    "set_outcome_value": LocalBackend._set_outcome_value,
    "get_roadmap": LocalBackend._get_roadmap,
    "record_decision": LocalBackend._record_decision,
    "get_decision": LocalBackend._get_decision,
    "list_decisions": LocalBackend._list_decisions,
    "review_decision": LocalBackend._review_decision,
    "render_memo": LocalBackend._render_memo,
    "render_stakeholder_message": LocalBackend._render_stakeholder_message,
    "get_outcome_history": LocalBackend._get_outcome_history,
    "get_outcome_interval": LocalBackend._get_outcome_interval,
    "get_outcome_inputs": LocalBackend._get_outcome_inputs,
    "import_survey": LocalBackend._import_survey,
    "get_survey_import_plan": LocalBackend._get_survey_import_plan,
    "commit_survey_import": LocalBackend._commit_survey_import,
    "rank_outcomes": LocalBackend._rank_outcomes,
    "get_outcome_delta": LocalBackend._get_outcome_delta,
    "record_bet": LocalBackend._record_bet,
    "get_bet": LocalBackend._get_bet,
    "list_bets": LocalBackend._list_bets,
    "advance_bet": LocalBackend._advance_bet,
    "add_disproof": LocalBackend._add_disproof,
    "remove_disproof": LocalBackend._remove_disproof,
    "evaluate_disproof": LocalBackend._evaluate_disproof,
    "measure_bet": LocalBackend._measure_bet,
    "add_segment": LocalBackend._add_segment,
    "get_segment": LocalBackend._get_segment,
    "list_segments": LocalBackend._list_segments,
    "delete_segment": LocalBackend._delete_segment,
    "suggest_segments": LocalBackend._suggest_segments,
    "accept_segment_candidate": LocalBackend._accept_segment_candidate,
    "get_segment_profile": LocalBackend._get_segment_profile,
    "choose_strategy": LocalBackend._choose_strategy,
    "list_strategies": LocalBackend._list_strategies,
    "get_odi_framework_guidelines": LocalBackend._get_odi_framework_guidelines,
    "get_capabilities": LocalBackend._get_capabilities,
    "get_capabilities_manifest": LocalBackend._get_capabilities_manifest,
    "accept_candidate": LocalBackend._accept_candidate,
    "reject_candidate": LocalBackend._reject_candidate,
    "merge_candidate": LocalBackend._merge_candidate,
    "suggest_duplicate_candidates": LocalBackend._suggest_duplicate_candidates,
    "merge_candidates": LocalBackend._merge_candidates,
    "get_outcome_score": LocalBackend._get_outcome_score,
    "get_brief": LocalBackend._get_brief,
    "track_bet": LocalBackend._track_bet,
    "get_measurement": LocalBackend._get_measurement,
    "list_signals": LocalBackend._list_signals,
    "mark_signal_read": LocalBackend._mark_signal_read,
    "dismiss_signal": LocalBackend._dismiss_signal,
    "segment_market": LocalBackend._segment_market,
    "get_segments": LocalBackend._get_segments,
    "open_study": LocalBackend._open_study,
    "list_studies": LocalBackend._list_studies,
    "list_study_usage": LocalBackend._list_study_usage,
    "get_strategy": LocalBackend._get_strategy,
    "propose_strategy": LocalBackend._propose_strategy,
    "link_outcome": LocalBackend._link_outcome,
    "unlink_outcome": LocalBackend._unlink_outcome,
    "get_outcome_alignments": LocalBackend._get_outcome_alignments,
    "get_traceability_report": LocalBackend._get_traceability_report,
    "links_add": LocalBackend._links_add,
    "links_list": LocalBackend._links_list,
    "links_remove": LocalBackend._links_remove,
    "links_traverse": LocalBackend._links_traverse,
    "links_suggest": LocalBackend._links_suggest,
    "add_theme": LocalBackend._add_theme,
    "rename_theme": LocalBackend._rename_theme,
    "delete_theme": LocalBackend._delete_theme,
    "list_themes": LocalBackend._list_themes,
    "get_theme_rollup": LocalBackend._get_theme_rollup,
    "list_theme_rollups": LocalBackend._list_theme_rollups,
    "assign_theme": LocalBackend._assign_theme,
    "unassign_theme": LocalBackend._unassign_theme,
    "search_outcomes": LocalBackend._search_outcomes,
    "get_health": LocalBackend._get_health,
}


class MCPBackend(Backend):
    """Delegate to a remote MCP server over HTTP."""

    def __init__(self, mcp_url: str | None = None, timeout: float | None = None) -> None:
        self.mcp_url = mcp_url or os.environ.get("AGENTIC_ODI_MCP_URL") or DEFAULT_MCP_URL
        self.timeout = timeout if timeout is not None else mcp_timeout()

    def call(self, tool_name: str, args: dict[str, Any]) -> Any:
        text = _call_mcp(tool_name, args, self.mcp_url, self.timeout)
        return _parse_remote(tool_name, text)


def _mcp_transport(url: str) -> StreamableHttpTransport | SSETransport:
    """The HTTP transport every CLI MCP client uses.

    Preserves FastMCP's URL-based transport selection (``SSETransport`` for
    ``/sse`` endpoints, ``StreamableHttpTransport`` otherwise) and attaches
    the per-install bearer token only for loopback origins (#704), through
    the same core helper the sidecar's MCP client uses.
    """
    from agentic_odi_core.sidecar_token import sidecar_auth_headers
    from fastmcp.client.transports import SSETransport, StreamableHttpTransport, infer_transport

    headers = sidecar_auth_headers(url)
    if isinstance(infer_transport(url), SSETransport):
        return SSETransport(url=url, headers=headers)
    return StreamableHttpTransport(url=url, headers=headers)


def _call_mcp(tool: str, args: dict[str, Any], mcp_url: str, timeout: float) -> str:
    from fastmcp import Client

    from agentic_odi_cli import flags

    if flags.is_enabled("developer_mode"):
        typer.echo(f"[debug] MCP call: {tool} args={args}", err=True)

    async def _run() -> str:
        async with Client(_mcp_transport(mcp_url), timeout=timeout, init_timeout=timeout) as client:
            result = await client.call_tool(tool, args)
            return result.content[0].text  # type: ignore[index]

    async def _guarded() -> str:
        return await asyncio.wait_for(_run(), timeout=timeout)

    try:
        return asyncio.run(_guarded())
    except asyncio.TimeoutError as exc:
        raise BackendError(
            f"timed out after {timeout:.0f}s contacting {mcp_url}",
            "Check the MCP server and network, then retry or raise AGENTIC_ODI_MCP_TIMEOUT.",
        ) from exc
    except Exception as exc:  # noqa: BLE001
        raise BackendError(
            f"could not reach MCP server at {mcp_url}: {exc}",
            "Start the MCP server (python -m agentic_odi_mcp_server) and check AGENTIC_ODI_MCP_URL.",
        ) from exc


_FLOAT_TOOLS = frozenset({"compute_opportunity"})

_ID_TOOLS = frozenset(
    {
        "delete_job",
        "delete_step",
        "delete_outcome",
        "delete_customer_outcome",
        "delete_evidence",
    }
)

_LIST_TOOLS = frozenset(
    {
        "get_jobs",
        "get_job_map",
        "get_outcomes",
        "list_customer_outcomes",
        "list_evidence",
        "list_signals",
        "list_scheduled_work",
        "segment_market",
        "get_segments",
        "links_list",
    }
)


def _serialize_plan(plan: Any) -> dict[str, Any]:
    """Render a ``SurveyPlan`` as the JSON shape the CLI and MCP share (B2.2)."""
    counts = {"accepted": 0, "unmatched": 0, "ambiguous": 0, "invalid": 0}
    rows: list[dict[str, Any]] = []
    for row in plan.rows:
        counts[row.status] += 1
        rows.append(
            {
                "line": row.line,
                "status": row.status,
                "reason": row.reason,
                "outcome_ref": row.outcome_ref,
                "suggestion": row.suggestion,
            }
        )
    counts["total"] = len(plan.rows)
    return {"rows": rows, "counts": counts, "writable": plan.writable}


def _parse_remote(tool_name: str, text: str) -> Any:
    """Parse a tool result, raising ``BackendError`` on the server's error text."""
    from agentic_odi_core.remote import parse_tool_result

    stripped = text.strip()
    problem = parse_tool_result(stripped)
    if problem is not None:
        raise BackendError(problem.message, problem.suggestion)

    if tool_name in _FLOAT_TOOLS:
        return _extract_float(stripped)
    if tool_name in _ID_TOOLS:
        return stripped.rsplit(": ", 1)[-1]
    if stripped == "null":
        return None

    payload = _extract_json(stripped)
    if tool_name in _LIST_TOOLS and not isinstance(payload, list):
        return [payload]
    return payload


def _extract_json(text: str) -> Any:
    """Parse the first complete JSON value in ``text``, prose and all.

    MCP replies often wrap a payload in a sentence, and that sentence can
    itself contain braces (``created {JOB-1}: [...]``). Each brace is tried as
    a start position with ``raw_decode``, so a stray one is skipped instead of
    swallowing the real payload, and the outermost value wins when payloads
    nest. Text with no parseable value is returned unchanged.
    """
    decoder = json.JSONDecoder()
    for index, char in enumerate(text):
        if char not in "{[":
            continue
        try:
            payload, _end = decoder.raw_decode(text, index)
        except json.JSONDecodeError:
            continue
        return payload
    return text


def _extract_float(text: str) -> float:
    try:
        return float(text.rsplit(":", 1)[-1].strip())
    except ValueError as exc:
        raise BackendError(text) from exc


@dataclass
class AutoBackend(Backend):
    """Prefer the local store, and reach for the MCP server only if it is unavailable.

    A locked or unopenable local store used to make every command fail even
    when an MCP server was running. Auto keeps the local-first path and falls
    back only for an unavailable store (or an unknown local tool), never for a
    domain refusal or a corrupt/upgrade/migration verdict.
    """

    def __init__(self, db_path: str | None = None, mcp_url: str | None = None) -> None:
        self._local = LocalBackend(db_path=db_path)
        self._mcp = MCPBackend(mcp_url=mcp_url)
        self._announced = False

    def call(self, tool_name: str, args: dict[str, Any]) -> Any:
        try:
            return self._local.call(tool_name, args)
        except (StoreUnavailableError, NotImplementedError) as local_error:
            try:
                result = self._mcp.call(tool_name, args)
            except BackendError as mcp_error:
                raise local_error from mcp_error
            if not self._announced:
                typer.echo("Local store unavailable; using the MCP server.", err=True)
                self._announced = True
            return result


@dataclass
class BackendConfig:
    backend: str | None = None
    db_path: str | None = None
    mcp_url: str | None = None


def get_backend(
    backend: str | None = None, db_path: str | None = None, mcp_url: str | None = None
) -> Backend:
    resolved = backend or os.environ.get("AGENTIC_ODI_BACKEND") or DEFAULT_BACKEND
    if resolved == "local":
        return LocalBackend(db_path=db_path)
    if resolved in {"mcp", "remote"}:
        return MCPBackend(mcp_url=mcp_url)
    if resolved == "auto":
        return AutoBackend(db_path=db_path, mcp_url=mcp_url)
    raise BackendError(f"unknown backend: {resolved}")


def resolve_backend(config: BackendConfig) -> Backend:
    if config.backend in {"mcp", "remote"} and config.db_path:
        typer.echo("Warning: --db is ignored when the backend is 'mcp'", err=True)
    return get_backend(backend=config.backend, db_path=config.db_path, mcp_url=config.mcp_url)


def require_backend() -> Backend:
    """Resolve the backend selected by the global CLI options."""
    from agentic_odi_cli import context

    return resolve_backend(context.config())


def call_tool(tool_name: str, args: dict[str, Any]) -> Any:
    """Call ``tool_name`` on the resolved backend, letting failures propagate.

    Unlike :func:`run_tool`, a :class:`BackendError` is raised rather than
    printed and turned into ``typer.Exit``. Interactive callers use this to show
    the server's reason and let the person correct the input.
    """
    return require_backend().call(tool_name, args)


def run_tool(tool_name: str, args: dict[str, Any]) -> Any:
    """Call ``tool_name`` on the resolved backend, reporting failures cleanly."""
    from agentic_odi_core.errors import ConfigurationError  # noqa: PLC0415

    try:
        return call_tool(tool_name, args)
    except BackendError as exc:
        message = str(exc)
        if message.startswith("Error: "):
            message = message[len("Error: ") :]
        typer.secho(f"Error: {message}", fg="red", err=True)
        if exc.suggestion:
            typer.secho(f"Hint: {exc.suggestion}", fg="yellow", err=True)
        raise typer.Exit(code=1) from exc
    except ConfigurationError as exc:
        # A bad environment variable fails fast, but a user running a command
        # should read one line naming it, not a traceback.
        typer.secho(f"Error: {exc}", fg="red", err=True)
        raise typer.Exit(code=1) from exc
