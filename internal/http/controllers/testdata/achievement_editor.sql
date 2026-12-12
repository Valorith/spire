-- Isolated test fixture for the editor tables from EQEmu #5119 (41006a4).
-- Omit unrelated task tables. This file only runs in temporary test databases.
CREATE TABLE character_data (
  id INT UNSIGNED PRIMARY KEY,
  account_id INT UNSIGNED NOT NULL,
  name VARCHAR(64) NOT NULL,
  level INT NOT NULL,
  class INT NOT NULL,
  ingame TINYINT NOT NULL,
  last_login INT NOT NULL,
  deleted_at DATETIME NULL
) ENGINE=InnoDB;

CREATE TABLE achievement_categories (
  id INT UNSIGNED NOT NULL,
  parent_id INT UNSIGNED NOT NULL DEFAULT 0,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  `name` VARCHAR(255) NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  icon VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE achievements (
  id INT UNSIGNED NOT NULL,
  `name` VARCHAR(255) NOT NULL DEFAULT '',
  description TEXT NOT NULL,
  icon_id INT UNSIGNED NOT NULL DEFAULT 0,
  points INT UNSIGNED NOT NULL DEFAULT 0,
  has_reward TINYINT UNSIGNED NOT NULL DEFAULT 0,
  client_flag TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  reset_on_version_change TINYINT UNSIGNED NOT NULL DEFAULT 1,
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id)
) ENGINE=InnoDB;

CREATE TABLE achievement_category_associations (
  category_id INT UNSIGNED NOT NULL,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  achievement_id INT UNSIGNED NOT NULL,
  display_text VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (category_id, achievement_id)
) ENGINE=InnoDB;

CREATE TABLE achievement_components (
  achievement_id INT UNSIGNED NOT NULL,
  component_type TINYINT UNSIGNED NOT NULL,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  component_id INT UNSIGNED NOT NULL,
  `name` TEXT NOT NULL,
  description TEXT NOT NULL,
  PRIMARY KEY (achievement_id, component_type, component_id)
) ENGINE=InnoDB;

CREATE TABLE achievement_associations (
  component_id INT UNSIGNED NOT NULL,
  required_count INT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (component_id)
) ENGINE=InnoDB;

CREATE TABLE achievement_criteria (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  achievement_id INT UNSIGNED NOT NULL,
  component_type TINYINT UNSIGNED NOT NULL,
  component_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  component_id INT UNSIGNED NOT NULL,
  event_type TINYINT UNSIGNED NOT NULL DEFAULT 0,
  progress_mode TINYINT UNSIGNED NOT NULL DEFAULT 0,
  behavior TINYINT UNSIGNED NOT NULL DEFAULT 0,
  target_id INT UNSIGNED NOT NULL DEFAULT 0,
  target_id2 INT UNSIGNED NOT NULL DEFAULT 0,
  target_value BIGINT NOT NULL DEFAULT 0,
  required_count INT UNSIGNED NOT NULL DEFAULT 1,
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY (achievement_id, component_type, component_id, event_type, target_id, target_id2)
) ENGINE=InnoDB;

CREATE TABLE achievement_cast_requirements (
  restriction_id INT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  requires_completed TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (restriction_id, achievement_id)
) ENGINE=InnoDB;

CREATE TABLE reward_sets (
  reward_set_id INT UNSIGNED NOT NULL,
  title VARCHAR(255) NOT NULL DEFAULT '',
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (reward_set_id)
) ENGINE=InnoDB;

CREATE TABLE reward_options (
  reward_set_id INT UNSIGNED NOT NULL,
  option_id INT UNSIGNED NOT NULL,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  label VARCHAR(255) NOT NULL DEFAULT '',
  common_to_all TINYINT UNSIGNED NOT NULL DEFAULT 0,
  flags TINYINT UNSIGNED NOT NULL DEFAULT 0,
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (reward_set_id, option_id)
) ENGINE=InnoDB;

CREATE TABLE rewards (
  reward_id INT UNSIGNED NOT NULL AUTO_INCREMENT,
  reward_type TINYINT UNSIGNED NOT NULL,
  reward_data_id INT UNSIGNED NOT NULL DEFAULT 0,
  amount BIGINT UNSIGNED NOT NULL DEFAULT 1,
  description VARCHAR(255) NOT NULL DEFAULT '',
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (reward_id)
) ENGINE=InnoDB;

CREATE TABLE reward_option_entries (
  reward_set_id INT UNSIGNED NOT NULL,
  option_id INT UNSIGNED NOT NULL,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  reward_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (reward_set_id, option_id, reward_id),
  UNIQUE KEY (reward_set_id, reward_id)
) ENGINE=InnoDB;

CREATE TABLE reward_sources (
  source_type TINYINT UNSIGNED NOT NULL,
  source_id BIGINT UNSIGNED NOT NULL,
  reward_set_id INT UNSIGNED NOT NULL,
  enabled TINYINT UNSIGNED NOT NULL DEFAULT 1,
  PRIMARY KEY (source_type, source_id)
) ENGINE=InnoDB;

CREATE TABLE reward_source_entries (
  source_type TINYINT UNSIGNED NOT NULL,
  source_id BIGINT UNSIGNED NOT NULL,
  `sequence` INT UNSIGNED NOT NULL DEFAULT 0,
  reward_id INT UNSIGNED NOT NULL,
  PRIMARY KEY (source_type, source_id, reward_id),
  UNIQUE KEY (source_type, source_id, `sequence`)
) ENGINE=InnoDB;

CREATE TABLE character_achievements (
  character_id INT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  completed_at INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (character_id, achievement_id)
) ENGINE=InnoDB;

CREATE TABLE character_achievement_progress (
  character_id INT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  component_type TINYINT UNSIGNED NOT NULL,
  component_sequence INT UNSIGNED NOT NULL DEFAULT 0,
  component_id INT UNSIGNED NOT NULL,
  current_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  completed TINYINT UNSIGNED NOT NULL DEFAULT 0,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at INT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (character_id, achievement_id, component_type, component_id)
) ENGINE=InnoDB;

CREATE TABLE character_achievement_rewards (
  character_id INT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  reward_id BIGINT UNSIGNED NOT NULL,
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  granted_at INT UNSIGNED NOT NULL DEFAULT 0,
  last_attempt_at INT UNSIGNED NOT NULL DEFAULT 0,
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (character_id, achievement_id, reward_id)
) ENGINE=InnoDB;

CREATE TABLE character_achievement_reward_selections (
  character_id INT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  reward_set_id INT UNSIGNED NOT NULL,
  selected_option_id INT UNSIGNED NOT NULL DEFAULT 0,
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  claimed_at INT UNSIGNED NOT NULL DEFAULT 0,
  last_attempt_at INT UNSIGNED NOT NULL DEFAULT 0,
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (character_id, achievement_id, reward_set_id),
  KEY (`status`, character_id)
) ENGINE=InnoDB;

CREATE TABLE character_achievement_pending_updates (
  update_id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  character_id INT UNSIGNED NOT NULL,
  source_target_type TINYINT UNSIGNED NOT NULL,
  source_target_id BIGINT UNSIGNED NOT NULL,
  `operation` TINYINT UNSIGNED NOT NULL,
  achievement_id INT UNSIGNED NOT NULL,
  component_type TINYINT UNSIGNED NOT NULL DEFAULT 0,
  component_id INT UNSIGNED NOT NULL DEFAULT 0,
  requested_value INT UNSIGNED NOT NULL DEFAULT 0,
  `version` INT UNSIGNED NOT NULL DEFAULT 0,
  `status` TINYINT UNSIGNED NOT NULL DEFAULT 0,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 0,
  created_at INT UNSIGNED NOT NULL,
  last_attempt_at INT UNSIGNED NOT NULL DEFAULT 0,
  last_error VARCHAR(255) NOT NULL DEFAULT '',
  PRIMARY KEY (update_id),
  KEY (character_id, `status`, update_id),
  KEY (`status`, character_id)
) ENGINE=InnoDB;
