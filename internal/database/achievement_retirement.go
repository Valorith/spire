package database

// AchievementRetirement belongs to Spire, never to the emulator schema.
// It intentionally has no connection FK. Deleting a saved connection also
// deletes its audit history, but must never release a retired achievement ID.
type AchievementRetirement struct {
	ContentKey    string `gorm:"type:char(64);primaryKey"`
	AchievementID uint32 `gorm:"primaryKey;autoIncrement:false"`
}

func (AchievementRetirement) TableName() string       { return "spire_achievement_retirements" }
func (AchievementRetirement) Connection() string      { return "spire" }
func (AchievementRetirement) Relationships() []string { return nil }
