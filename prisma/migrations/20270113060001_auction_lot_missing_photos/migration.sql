BEGIN;

ALTER TABLE auction_lot_dispatches
  ADD COLUMN missing_photo_lots JSONB,
  ADD CONSTRAINT auction_lot_dispatches_missing_photo_lots_array
    CHECK (missing_photo_lots IS NULL OR jsonb_typeof(missing_photo_lots) = 'array');

COMMIT;
