from typing import TypedDict

from psycopg.sql import Identifier

from app.config import CHANGESET_WAY_REVERSALS_PAGE_SIZE
from app.lib.standard.pagination import (
    StandardPaginationRequestLike,
    sp_paginate_query,
)
from app.models.element import (
    TYPED_ELEMENT_ID_WAY_MAX,
    TYPED_ELEMENT_ID_WAY_MIN,
    ElementId,
    TypedElementId,
)
from app.models.types import ChangesetId, SequenceId


class _WayReversal(TypedDict):
    sequence_id: SequenceId
    typed_id: TypedElementId
    version: int
    missing: bool
    start_node: ElementId
    end_node: ElementId
    oneway_before: str | None
    oneway_after: str | None


class WayReversalQuery:
    @staticmethod
    async def paginate(
        changeset_id: ChangesetId,
        state: StandardPaginationRequestLike,
        *,
        oneway_only: bool,
    ):
        """Compare each way upload to its immediate predecessor, even across changesets."""
        # Show one shared segment, including for closed ways and repeated first nodes.
        return await sp_paginate_query(
            _WayReversal,
            state,
            select=t"""
                e.sequence_id, e.typed_id, e.version, prev.typed_id IS NULL AS missing,
                e.members[1] AS start_node,
                (array_remove(e.members, e.members[1]))[1] AS end_node,
                prev.tags -> 'oneway' AS oneway_before, e.tags -> 'oneway' AS oneway_after
            """,
            from_=t"""
                element e
                LEFT JOIN element prev
                  ON prev.typed_id = e.typed_id AND prev.version = e.version - 1
            """,
            where=t"""
                e.changeset_id = {changeset_id}
                AND e.typed_id BETWEEN {TYPED_ELEMENT_ID_WAY_MIN} AND {TYPED_ELEMENT_ID_WAY_MAX}
                AND e.visible AND e.version > 1 AND cardinality(e.members) >= 2
                AND (NOT {oneway_only} OR e.tags ? 'oneway' OR prev.tags ? 'oneway')
                AND (prev.typed_id IS NULL OR (
                    prev.visible AND prev.members <> e.members
                    AND prev.members = array_reverse(e.members)
                ))
            """,
            cursor_sql=Identifier('e', 'sequence_id'),
            id_sql=Identifier('e', 'typed_id'),
            cursor_key='sequence_id',
            id_key='typed_id',
            page_size=CHANGESET_WAY_REVERSALS_PAGE_SIZE,
        )
