from unittest.mock import AsyncMock, call

import pytest

from app.lib.storage import TRACE_STORAGE
from app.models.types import StorageKey, TraceId
from app.queries.trace_query import TraceQuery


@pytest.mark.parametrize('error', [FileNotFoundError, PermissionError])
async def test_raw_trace_read_racing_with_recompression(
    monkeypatch: pytest.MonkeyPatch, error: type[Exception]
):
    before = {'file_id': StorageKey('before')}
    after = {'file_id': StorageKey('after')}
    lookup = AsyncMock(side_effect=[before, after])
    load = AsyncMock(side_effect=[error(), b'original archive'])
    monkeypatch.setattr(TraceQuery, 'get_by_id', lookup)
    monkeypatch.setattr(type(TRACE_STORAGE), 'load', load)

    trace_id = TraceId(42)
    assert await TraceQuery.get_one_data_by_id(trace_id) == b'original archive'
    assert lookup.await_args_list == [call(trace_id), call(trace_id)]
    assert load.await_args_list == [call('before'), call('after')]


async def test_raw_trace_read_does_not_retry_unchanged_key(
    monkeypatch: pytest.MonkeyPatch,
):
    lookup = AsyncMock(return_value={'file_id': StorageKey('same')})
    load = AsyncMock(side_effect=PermissionError('storage'))
    monkeypatch.setattr(TraceQuery, 'get_by_id', lookup)
    monkeypatch.setattr(type(TRACE_STORAGE), 'load', load)

    with pytest.raises(PermissionError, match='storage'):
        await TraceQuery.get_one_data_by_id(TraceId(42))
    load.assert_awaited_once_with('same')
