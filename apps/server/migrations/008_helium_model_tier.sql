-- Migrate mrps.model_tier from 'hydrogen' to 'helium' (preserving historical mrps.model slugs)

ALTER TABLE mrps
  DROP CONSTRAINT IF EXISTS mrps_model_tier_check;

UPDATE mrps
SET model_tier = 'helium'
WHERE model_tier = 'hydrogen';

ALTER TABLE mrps
  ALTER COLUMN model_tier SET DEFAULT 'helium';

ALTER TABLE mrps
  ADD CONSTRAINT mrps_model_tier_check
  CHECK (model_tier IN ('helium', 'neon'));
