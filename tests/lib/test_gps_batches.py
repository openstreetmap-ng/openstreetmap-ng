from concurrent.futures import ThreadPoolExecutor

from speedup import gps_trace_pixel_batches


def test_independent_pixel_iterators_are_thread_safe():
    def rasterize():
        batches = gps_trace_pixel_batches([[(-90.0, 0.0), (0.0, 0.0)]], 14)
        count = 0
        for batch in batches:
            assert 0 < len(batch) <= 8192
            count += len(batch)
        return count

    with ThreadPoolExecutor(max_workers=2) as executor:
        first = executor.submit(rasterize)
        second = executor.submit(rasterize)
        assert first.result(timeout=30) == second.result(timeout=30) == 1048577
