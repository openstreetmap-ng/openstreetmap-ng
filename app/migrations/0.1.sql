-- Keep short runs of projected edges, not every pixel at every zoom. Cost
-- depends on the number of GPS samples even for a transcontinental segment.
CREATE TABLE gps_trace_block (
    trace_id bigint NOT NULL,
    part integer NOT NULL,
    block_no integer NOT NULL,
    bounds box NOT NULL,
    edges double precision[][] NOT NULL,
    PRIMARY KEY (trace_id, part, block_no)
);

CREATE FUNCTION gps_mercator_y(lat double precision)
RETURNS double precision
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT greatest(0., least(1.,
        0.5 - asinh(tan(radians(greatest(-85.0511287798066, least(85.0511287798066, lat)))))
            / (2 * pi())
    ));
$$;

CREATE FUNCTION gps_trace_blocks(source_id bigint, lines geometry)
RETURNS SETOF gps_trace_block
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    WITH pairs AS (
        SELECT path[1] AS part, (path[2] - 1) / 64 AS block_no,
            ST_X(ST_StartPoint(geom)) AS lon0, ST_Y(ST_StartPoint(geom)) AS lat0,
            ST_X(ST_EndPoint(geom)) AS lon1, ST_Y(ST_EndPoint(geom)) AS lat1
        FROM ST_DumpSegments(lines)
    ), projected AS MATERIALIZED (
        SELECT part, block_no,
            (lon0 + 180.) / 360. AS x0, gps_mercator_y(lat0) AS y0,
            -- Select the short arc before pixel rounding, keeping exact ties
            -- unwrapped. Adjacent world copies are handled at query time.
            (lon1 + 180.) / 360. + CASE
                WHEN lon1 - lon0 > 180 THEN -1
                WHEN lon1 - lon0 < -180 THEN 1
                ELSE 0
            END AS x1, gps_mercator_y(lat1) AS y1
        FROM pairs
    )
    SELECT source_id, part, block_no,
        box(point(min(least(x0, x1)), min(least(y0, y1))),
            point(max(greatest(x0, x1)), max(greatest(y0, y1)))),
        array_agg(ARRAY[x0, y0, x1, y1])
    FROM projected
    GROUP BY part, block_no;
$$;

CREATE FUNCTION gps_sync_trace_blocks()
RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        DELETE FROM gps_trace_block WHERE trace_id = OLD.id;
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.visibility IN ('public', 'identifiable') THEN
        INSERT INTO gps_trace_block SELECT * FROM gps_trace_blocks(NEW.id, NEW.segments);
    END IF;
    RETURN NULL;
END;
$$;

-- Creating the trigger before backfilling keeps the initial copy and
-- subsequent changes together in the migration transaction.
CREATE TRIGGER gps_sync_trace
AFTER INSERT OR UPDATE OF id, segments, visibility OR DELETE ON trace
FOR EACH ROW EXECUTE FUNCTION gps_sync_trace_blocks();

INSERT INTO gps_trace_block
SELECT b.* FROM trace t
CROSS JOIN LATERAL gps_trace_blocks(t.id, t.segments) b
WHERE t.visibility IN ('public', 'identifiable');

CREATE INDEX gps_trace_block_bounds_idx ON gps_trace_block USING gist (bounds);
