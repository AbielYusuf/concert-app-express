-- Add optional festival detail columns to artists table in concert_express_dev.
USE `concert_express_dev`;

ALTER TABLE `artists`
  ADD COLUMN `genre` VARCHAR(100) NULL DEFAULT NULL AFTER `photo`,
  ADD COLUMN `origin` VARCHAR(120) NULL DEFAULT NULL AFTER `genre`,
  ADD COLUMN `instagram_url` VARCHAR(500) NULL DEFAULT NULL AFTER `origin`,
  ADD COLUMN `spotify_url` VARCHAR(500) NULL DEFAULT NULL AFTER `instagram_url`;
