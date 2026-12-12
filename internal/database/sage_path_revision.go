package database

// SagePathRevision is Spire metadata. EQEmu's grid_entries primary key
// includes a reusable sequence number and cannot identify a waypoint after
// a path is renumbered. No columns are added to the game schema.
type SagePathRevision struct {
	ConnectionID uint   `gorm:"primaryKey;autoIncrement:false"`
	ZoneID       int    `gorm:"primaryKey;autoIncrement:false"`
	GridID       int    `gorm:"primaryKey;autoIncrement:false"`
	Revision     string `gorm:"type:char(36);not null"`
}

func (SagePathRevision) TableName() string       { return "spire_sage_path_revisions" }
func (SagePathRevision) Connection() string      { return "spire" }
func (SagePathRevision) Relationships() []string { return nil }
