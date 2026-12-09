-- Add optional 2D seat selection columns to concert_express_dev.
USE `concert_express_dev`;

ALTER TABLE `order_items`
  ADD COLUMN `seat_labels` VARCHAR(500) NULL DEFAULT NULL AFTER `subtotal`;

ALTER TABLE `tickets`
  ADD COLUMN `seat_label` VARCHAR(20) NULL DEFAULT NULL AFTER `code`;
