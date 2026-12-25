-- Optional owner/grill weather location. Coordinates are rounded before storage.
-- Existing samples and encrypted account records are untouched.
CREATE TABLE IF NOT EXISTS weather_config (
 user_id TEXT NOT NULL, grill_id TEXT NOT NULL,
 latitude REAL NOT NULL CHECK(latitude BETWEEN -90 AND 90),
 longitude REAL NOT NULL CHECK(longitude BETWEEN -180 AND 180),
 PRIMARY KEY (user_id, grill_id)
);
