-- Create articles table for Z FEST editorial blog/article CMS in concert_express_dev.
USE `concert_express_dev`;

CREATE TABLE IF NOT EXISTS `articles` (
  `id` BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `title` VARCHAR(220) NOT NULL,
  `slug` VARCHAR(240) NOT NULL,
  `category` VARCHAR(80) NOT NULL DEFAULT 'News',
  `excerpt` VARCHAR(500) NULL DEFAULT NULL,
  `content` LONGTEXT NOT NULL,
  `cover_image` VARCHAR(500) NULL DEFAULT NULL,
  `author_name` VARCHAR(120) NOT NULL DEFAULT 'Z FEST Editorial',
  `status` ENUM('draft', 'published') NOT NULL DEFAULT 'draft',
  `published_at` DATETIME(6) NULL DEFAULT NULL,
  `created_at` DATETIME(6) NOT NULL,
  `updated_at` DATETIME(6) NOT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_articles_slug` (`slug`),
  KEY `idx_articles_status_published` (`status`, `published_at`),
  KEY `idx_articles_category` (`category`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
