USE `concert_express_dev`;

ALTER TABLE `payments`
  MODIFY COLUMN `method` ENUM('bank_transfer', 'qris', 'midtrans') NOT NULL DEFAULT 'bank_transfer';
