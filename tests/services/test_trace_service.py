from compression import zstd
from types import SimpleNamespace
from typing import Any

import pytest

from app.models.types import StorageKey, TraceId
from app.services import trace_service
from app.services.trace_service import _recompress_trace_file


class _FakeStorage:
    """Minimal stand-in for the trace storage backend."""

    def __init__(self) -> None:
        self.saved: list[tuple[bytes, str, dict[str, str] | None]] = []
        self.deleted: list[StorageKey] = []

    async def save(
        self,
        data: bytes,
        suffix: str,
        metadata: dict[str, str] | None = None,
    ) -> StorageKey:
        self.saved.append((data, suffix, metadata))
        return StorageKey(f'new{len(self.saved)}{suffix}')

    async def delete(self, key: StorageKey) -> None:
        self.deleted.append(key)


def _install_sync_compressor(monkeypatch: pytest.MonkeyPatch) -> bytes:
    """Replace the thread-based heavy compressor with a synchronous call.

    The test session shares one event loop; creating the default executor here
    leaves worker threads alive until interpreter shutdown, which crashes the
    Cython-compiled test run during teardown. The compression itself is still
    real zstd at the heavy level.
    """
    frame = zstd.compress(
        b'<gpx></gpx>',
        options={zstd.CompressionParameter.compression_level: 22},
    )

    async def fake_compress_heavier(buffer: bytes):
        return SimpleNamespace(data=frame, suffix='.zst', metadata={'zstd_level': '22'})

    monkeypatch.setattr(
        trace_service.TraceFile, 'compress_heavier', fake_compress_heavier
    )
    return frame


async def test_recompression_swaps_file_id_and_deletes_old_file(
    monkeypatch: pytest.MonkeyPatch,
):
    frame = _install_sync_compressor(monkeypatch)
    storage = _FakeStorage()
    updates: list[dict[str, Any]] = []

    async def fake_update(table: str, values: dict[str, Any], **kwargs: Any):
        updates.append({'table': table, 'values': values, **kwargs})
        return ('1',)

    monkeypatch.setattr(trace_service, 'TRACE_STORAGE', storage)
    monkeypatch.setattr(trace_service, 'db_update', fake_update)

    old_file_id = StorageKey('old.zst')
    await _recompress_trace_file(TraceId(1), old_file_id, b'<gpx></gpx>')

    assert storage.saved, 'the recompressed file must be saved'
    data, suffix, metadata = storage.saved[0]
    assert suffix == '.zst'
    assert metadata == {'zstd_level': '22'}
    assert data == frame, 'the heavy frame must be stored as is'
    assert data.startswith(b'\x28\xb5\x2f\xfd'), 'payload must be a zstd frame'

    assert len(updates) == 1
    assert updates[0]['table'] == 'trace'
    assert updates[0]['where'] == {'id': TraceId(1), 'file_id': old_file_id}
    assert updates[0]['values'] == {'file_id': 'new1.zst'}

    assert storage.deleted == [old_file_id], (
        'the old file must be removed after the swap'
    )


async def test_recompression_keeps_old_file_when_trace_moved_on(
    monkeypatch: pytest.MonkeyPatch,
):
    _install_sync_compressor(monkeypatch)
    storage = _FakeStorage()

    async def fake_update(table: str, values: dict[str, Any], **kwargs: Any):
        # The trace no longer references the file that was recompressed.
        return None

    monkeypatch.setattr(trace_service, 'TRACE_STORAGE', storage)
    monkeypatch.setattr(trace_service, 'db_update', fake_update)

    old_file_id = StorageKey('old.zst')
    await _recompress_trace_file(TraceId(1), old_file_id, b'<gpx></gpx>')

    assert storage.saved, 'the recompressed file is still saved first'
    assert storage.deleted == [StorageKey('new1.zst')], (
        'the orphaned new file is removed'
    )
    assert old_file_id not in storage.deleted, 'the current file must survive'


async def test_recompression_failure_does_not_propagate(
    monkeypatch: pytest.MonkeyPatch,
):
    storage = _FakeStorage()

    async def failing_compress(buffer: bytes):
        raise RuntimeError('compression exploded')

    monkeypatch.setattr(trace_service.TraceFile, 'compress_heavier', failing_compress)
    monkeypatch.setattr(trace_service, 'TRACE_STORAGE', storage)

    # The upload already succeeded, so a background failure must not raise.
    await _recompress_trace_file(TraceId(1), StorageKey('old.zst'), b'<gpx></gpx>')

    assert storage.saved == []
    assert storage.deleted == []


async def test_recompression_cleans_up_when_update_fails(
    monkeypatch: pytest.MonkeyPatch,
):
    _install_sync_compressor(monkeypatch)
    storage = _FakeStorage()

    async def failing_update(table: str, values: dict[str, Any], **kwargs: Any):
        raise RuntimeError('database unavailable')

    monkeypatch.setattr(trace_service, 'TRACE_STORAGE', storage)
    monkeypatch.setattr(trace_service, 'db_update', failing_update)

    await _recompress_trace_file(TraceId(1), StorageKey('old.zst'), b'<gpx></gpx>')

    assert storage.deleted == [StorageKey('new1.zst')], (
        'the orphaned new file is removed'
    )
