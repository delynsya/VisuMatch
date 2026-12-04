ALTER TABLE `Users`
  ADD COLUMN `trial_used` BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN `trial_started_at` DATETIME(0) NULL,
  ADD COLUMN `trial_ends_at` DATETIME(0) NULL,
  ADD COLUMN `ever_purchased` BOOLEAN NOT NULL DEFAULT false;

UPDATE `Users`
  SET `trial_used` = true
  WHERE `trial_used_at` IS NOT NULL;
