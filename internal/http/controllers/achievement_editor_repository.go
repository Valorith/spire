package controllers

import (
	"database/sql"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

type achievementEditorRepository struct {
	db *gorm.DB
}

var achievementEditorDurableCharacterStateTables = []string{
	"character_achievements",
	"character_achievement_progress",
	"character_achievement_rewards",
	"character_achievement_reward_selections",
	"character_achievement_pending_updates",
}

const achievementEditorRewardSourceType uint8 = 1

type achievementEditorDefinitionFilters struct {
	Search     string
	Enabled    *bool
	CategoryID *uint32
	EventType  *uint8
	RewardType *uint8
	RewardMode string
	Sort       string
	Direction  string
	Page       int
	Limit      int
}

const achievementEditorDefinitionSummarySelect = `
		a.id, a.name, a.description, a.icon_id, a.points,
		a.version, a.enabled,
		(SELECT COUNT(*) FROM achievement_category_associations ca WHERE ca.achievement_id = a.id) AS category_count,
		(SELECT COUNT(*) FROM achievement_components ac WHERE ac.achievement_id = a.id) AS component_count,
		(SELECT COUNT(*) FROM achievement_criteria cr WHERE cr.achievement_id = a.id) AS criterion_count,
		(SELECT COUNT(*) FROM reward_source_entries rse
			WHERE rse.source_type = 1 AND rse.source_id = a.id) +
		(SELECT COUNT(*) FROM reward_sources rs
			JOIN reward_option_entries roe ON roe.reward_set_id = rs.reward_set_id
			WHERE rs.source_type = 1 AND rs.source_id = a.id) AS reward_count,
		(SELECT COUNT(*) FROM achievement_cast_requirements x WHERE x.achievement_id = a.id) AS requirement_count,
		(SELECT COUNT(*) FROM reward_sources rs WHERE rs.source_type = 1 AND rs.source_id = a.id) AS reward_set_count,
		COALESCE((
			SELECT GROUP_CONCAT(cat.name ORDER BY assoc.sequence, assoc.category_id SEPARATOR ', ')
			FROM achievement_category_associations assoc
			JOIN achievement_categories cat ON cat.id = assoc.category_id
			WHERE assoc.achievement_id = a.id
		), '') AS category_names`

func newAchievementEditorRepository(db *gorm.DB) *achievementEditorRepository {
	return &achievementEditorRepository{db: db}
}

func (r *achievementEditorRepository) listDefinitions(filters achievementEditorDefinitionFilters) ([]achievementEditorDefinitionSummary, int64, error) {
	base := r.db.Table("achievements a")
	search := strings.TrimSpace(filters.Search)
	if search != "" {
		like := "%" + search + "%"
		if id, err := strconv.ParseUint(search, 10, 32); err == nil {
			base = base.Where("a.id = ? OR a.name LIKE ? OR a.description LIKE ?", id, like, like)
		} else {
			base = base.Where("a.name LIKE ? OR a.description LIKE ?", like, like)
		}
	}
	if filters.Enabled != nil {
		base = base.Where("a.enabled = ?", boolToTinyInt(*filters.Enabled))
	}
	if filters.CategoryID != nil {
		base = base.Where(`EXISTS (
			SELECT 1 FROM achievement_category_associations ca
			WHERE ca.achievement_id = a.id AND ca.category_id = ?
		)`, *filters.CategoryID)
	}
	if filters.EventType != nil {
		base = base.Where(`EXISTS (
			SELECT 1 FROM achievement_criteria cr
			WHERE cr.achievement_id = a.id AND cr.event_type = ?
		)`, *filters.EventType)
	}
	if filters.RewardType != nil {
		base = base.Where(`(
			EXISTS (
				SELECT 1 FROM reward_source_entries rse
				JOIN rewards r ON r.reward_id = rse.reward_id
				WHERE rse.source_type = 1 AND rse.source_id = a.id AND r.reward_type = ?
			) OR EXISTS (
				SELECT 1 FROM reward_sources rs
				JOIN reward_option_entries roe ON roe.reward_set_id = rs.reward_set_id
				JOIN rewards r ON r.reward_id = roe.reward_id
				WHERE rs.source_type = 1 AND rs.source_id = a.id AND r.reward_type = ?
			)
		)`, *filters.RewardType, *filters.RewardType)
	}
	switch filters.RewardMode {
	case "any":
		base = base.Where(`(
			EXISTS (SELECT 1 FROM reward_source_entries rse WHERE rse.source_type = 1 AND rse.source_id = a.id)
			OR EXISTS (SELECT 1 FROM reward_sources rs WHERE rs.source_type = 1 AND rs.source_id = a.id)
		)`)
	case "automatic":
		base = base.Where(`EXISTS (SELECT 1 FROM reward_source_entries rse
			WHERE rse.source_type = 1 AND rse.source_id = a.id)`)
	case "selectable":
		base = base.Where("EXISTS (SELECT 1 FROM reward_sources rs WHERE rs.source_type = 1 AND rs.source_id = a.id)")
	case "none":
		base = base.Where(`
			NOT EXISTS (SELECT 1 FROM reward_source_entries rse WHERE rse.source_type = 1 AND rse.source_id = a.id)
			AND NOT EXISTS (SELECT 1 FROM reward_sources rs WHERE rs.source_type = 1 AND rs.source_id = a.id)
		`)
	}

	var total int64
	if err := base.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	sorts := map[string]string{
		"id": "a.id", "name": "a.name", "points": "a.points",
		"version": "a.version", "enabled": "a.enabled",
		"categories": "category_count", "components": "component_count",
		"criteria": "criterion_count", "rewards": "reward_count",
	}
	sortColumn, ok := sorts[filters.Sort]
	if !ok {
		sortColumn = "a.name"
	}
	direction := "ASC"
	if strings.EqualFold(filters.Direction, "desc") {
		direction = "DESC"
	}
	rows := make([]achievementEditorDefinitionSummary, 0)
	if err := base.Select(achievementEditorDefinitionSummarySelect).
		Order(sortColumn + " " + direction + ", a.id ASC").
		Limit(filters.Limit).Offset((filters.Page - 1) * filters.Limit).
		Scan(&rows).Error; err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// loadDefinitionSummaries hydrates the count-heavy catalog projection for a
// bounded page of IDs. Character-state filtering deliberately works from a
// lightweight definition projection first so these correlated counts never run
// across the entire achievement catalog.
func (r *achievementEditorRepository) loadDefinitionSummaries(ids []uint32) (map[uint32]achievementEditorDefinitionSummary, error) {
	result := make(map[uint32]achievementEditorDefinitionSummary, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	rows := make([]achievementEditorDefinitionSummary, 0, len(ids))
	if err := r.db.Table("achievements a").
		Select(achievementEditorDefinitionSummarySelect).
		Where("a.id IN ?", ids).
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		result[row.ID] = row
	}
	return result, nil
}

func (r *achievementEditorRepository) loadDefinition(id uint32) (achievementEditorGraph, error) {
	graph := achievementEditorGraph{
		Associations: make([]achievementEditorAssociation, 0),
		Components:   make([]achievementEditorComponent, 0),
		Rewards:      make([]achievementEditorReward, 0),
		Requirements: make([]achievementEditorCastRequirement, 0),
	}
	if err := r.db.Table("achievements").Where("id = ?", id).Take(&graph).Error; err != nil {
		return graph, err
	}
	if err := r.db.Table("achievement_category_associations association").
		Select("association.achievement_id, association.category_id, association.sequence, association.display_text, category.name AS category_name").
		Joins("LEFT JOIN achievement_categories category ON category.id = association.category_id").
		Where("association.achievement_id = ?", id).
		Order("association.sequence, association.category_id").
		Scan(&graph.Associations).Error; err != nil {
		return graph, err
	}

	type componentRow struct {
		AchievementID     uint32 `gorm:"column:achievement_id"`
		ComponentType     uint8  `gorm:"column:component_type"`
		Sequence          uint32 `gorm:"column:sequence"`
		ComponentID       uint32 `gorm:"column:component_id"`
		Name              string `gorm:"column:name"`
		Description       string `gorm:"column:description"`
		PresentationCount uint32 `gorm:"column:presentation_count"`
	}
	componentRows := make([]componentRow, 0)
	if err := r.db.Table("achievement_components component").
		Select(`component.achievement_id, component.component_type, component.sequence,
			component.component_id, component.name, component.description,
			COALESCE(component_count.required_count, 1) AS presentation_count`).
		Joins("LEFT JOIN achievement_associations component_count ON component_count.component_id = component.component_id").
		Where("component.achievement_id = ?", id).
		Order("component.component_type, component.sequence, component.component_id").
		Scan(&componentRows).Error; err != nil {
		return graph, err
	}
	criteria := make([]achievementEditorCriterion, 0)
	if err := r.db.Table("achievement_criteria").Where("achievement_id = ?", id).
		Order("component_type, component_sequence, component_id, id").Scan(&criteria).Error; err != nil {
		return graph, err
	}
	realComponentKeys := make(map[string]struct{}, len(componentRows))
	for _, row := range componentRows {
		realComponentKeys[achievementEditorComponentKey(row.ComponentType, row.ComponentID)] = struct{}{}
	}
	criteriaByComponent, orphanComponentOrder := achievementEditorGroupCriteriaForLoad(criteria, realComponentKeys)
	componentCountByID := make(map[uint32]uint32, len(componentRows))
	for _, row := range componentRows {
		count := row.PresentationCount
		if count == 0 {
			count = 1
		}
		componentCountByID[row.ComponentID] = count
		key := achievementEditorComponentKey(row.ComponentType, row.ComponentID)
		component := achievementEditorComponent{
			AchievementID: row.AchievementID, ComponentType: row.ComponentType,
			Sequence: row.Sequence, ComponentID: row.ComponentID,
			Name: row.Name, Description: row.Description,
			PresentationCount: count,
			Criteria:          criteriaByComponent[key],
		}
		if component.Criteria == nil {
			component.Criteria = make([]achievementEditorCriterion, 0)
		}
		graph.Components = append(graph.Components, component)
	}
	if len(orphanComponentOrder) > 0 {
		orphanComponentIDs := make([]uint32, 0, len(orphanComponentOrder))
		seenComponentIDs := make(map[uint32]struct{}, len(orphanComponentOrder))
		for _, key := range orphanComponentOrder {
			rows := criteriaByComponent[key]
			if len(rows) == 0 {
				continue
			}
			componentID := rows[0].ComponentID
			if _, seen := seenComponentIDs[componentID]; !seen {
				seenComponentIDs[componentID] = struct{}{}
				orphanComponentIDs = append(orphanComponentIDs, componentID)
			}
		}
		countRows := make([]struct {
			ComponentID   uint32 `gorm:"column:component_id"`
			RequiredCount uint32 `gorm:"column:required_count"`
		}, 0)
		if err := r.db.Table("achievement_associations").
			Select("component_id, required_count").
			Where("component_id IN ?", orphanComponentIDs).
			Scan(&countRows).Error; err != nil {
			return graph, err
		}
		for _, row := range countRows {
			if row.RequiredCount == 0 {
				componentCountByID[row.ComponentID] = 1
			} else {
				componentCountByID[row.ComponentID] = row.RequiredCount
			}
		}
		for _, key := range orphanComponentOrder {
			rows := criteriaByComponent[key]
			if len(rows) == 0 {
				continue
			}
			first := rows[0]
			count := componentCountByID[first.ComponentID]
			if count == 0 {
				count = 1
			}
			graph.Components = append(graph.Components, achievementEditorComponent{
				AchievementID:         id,
				ComponentType:         first.ComponentType,
				Sequence:              first.ComponentSequence,
				ComponentID:           first.ComponentID,
				Name:                  "Missing component row — recovery required",
				Description:           "These criteria are preserved but cannot be evaluated until an editor explicitly restores their component.",
				PresentationCount:     count,
				Criteria:              rows,
				RecoveryOnly:          true,
				RecoveryReason:        "The achievement_components row for these stored criteria is missing. Restore the component to keep the criteria, or explicitly delete the orphan criteria.",
				RecoveryCriteriaCount: len(rows),
			})
		}
	}

	type rewardRow struct {
		RewardID     string `gorm:"column:reward_id"`
		Sequence     uint32 `gorm:"column:sequence"`
		RewardType   uint8  `gorm:"column:reward_type"`
		RewardDataID uint32 `gorm:"column:reward_data_id"`
		Amount       string `gorm:"column:amount"`
		Description  string `gorm:"column:description"`
		Enabled      bool   `gorm:"column:enabled"`
	}
	rewardRows := make([]rewardRow, 0)
	if err := r.db.Table("reward_source_entries source_entry").
		Select(`reward.reward_id, source_entry.sequence, reward.reward_type,
			reward.reward_data_id, reward.amount, reward.description, reward.enabled`).
		Joins("JOIN rewards reward ON reward.reward_id = source_entry.reward_id").
		Where("source_entry.source_type = ? AND source_entry.source_id = ?", achievementEditorRewardSourceType, id).
		Order("source_entry.sequence, reward.reward_id").Scan(&rewardRows).Error; err != nil {
		return graph, err
	}
	loadedRewardIDs := make(map[string]struct{}, len(rewardRows))
	for _, row := range rewardRows {
		loadedRewardIDs[row.RewardID] = struct{}{}
		graph.Rewards = append(graph.Rewards, achievementEditorReward{
			RewardID: row.RewardID, Sequence: row.Sequence, RewardType: row.RewardType,
			RewardDataID: row.RewardDataID, Amount: row.Amount,
			Description: row.Description, Enabled: row.Enabled,
		})
	}

	set := achievementEditorRewardSet{Options: make([]achievementEditorRewardOption, 0), Mappings: make([]achievementEditorRewardMapping, 0)}
	setResult := r.db.Table("reward_sources source").
		Select(`reward_set.reward_set_id, reward_set.title, reward_set.enabled,
			source.enabled AS source_enabled,
			(SELECT COUNT(*) FROM reward_sources usage_source WHERE usage_source.reward_set_id = source.reward_set_id) AS source_count`).
		Joins("JOIN reward_sets reward_set ON reward_set.reward_set_id = source.reward_set_id").
		Where("source.source_type = ? AND source.source_id = ?", achievementEditorRewardSourceType, id).Take(&set)
	if setResult.Error == nil {
		set.Shared = set.SourceCount > 1
		if err := r.db.Table("reward_options").Where("reward_set_id = ?", set.RewardSetID).
			Order("sequence, option_id").Scan(&set.Options).Error; err != nil {
			return graph, err
		}
		if err := r.db.Table("reward_option_entries").Where("reward_set_id = ?", set.RewardSetID).
			Order("option_id, sequence, reward_id").Scan(&set.Mappings).Error; err != nil {
			return graph, err
		}
		selectableIDs := make([]string, 0, len(set.Mappings))
		selectableSequence := make(map[string]uint32, len(set.Mappings))
		for _, mapping := range set.Mappings {
			selectableSequence[mapping.RewardID] = mapping.Sequence
			if _, loaded := loadedRewardIDs[mapping.RewardID]; !loaded {
				loadedRewardIDs[mapping.RewardID] = struct{}{}
				selectableIDs = append(selectableIDs, mapping.RewardID)
			}
		}
		for i := range graph.Rewards {
			_, graph.Rewards[i].AlsoAutomatic = selectableSequence[graph.Rewards[i].RewardID]
		}
		if len(selectableIDs) > 0 {
			selectableRewards := make([]rewardRow, 0, len(selectableIDs))
			if err := r.db.Table("rewards").Where("reward_id IN ?", selectableIDs).
				Order("reward_id").Scan(&selectableRewards).Error; err != nil {
				return graph, err
			}
			for _, row := range selectableRewards {
				graph.Rewards = append(graph.Rewards, achievementEditorReward{
					RewardID: row.RewardID, Sequence: selectableSequence[row.RewardID], RewardType: row.RewardType,
					RewardDataID: row.RewardDataID, Amount: row.Amount,
					Description: row.Description, Enabled: row.Enabled,
				})
			}
		}
		graph.RewardSet = &set
	} else if !errors.Is(setResult.Error, gorm.ErrRecordNotFound) {
		return graph, setResult.Error
	}
	if err := r.db.Table("achievement_cast_requirements").Where("achievement_id = ?", id).
		Order("restriction_id").Scan(&graph.Requirements).Error; err != nil {
		return graph, err
	}
	return graph, nil
}

func achievementEditorGroupCriteriaForLoad(
	criteria []achievementEditorCriterion,
	realComponentKeys map[string]struct{},
) (map[string][]achievementEditorCriterion, []string) {
	criteriaByComponent := make(map[string][]achievementEditorCriterion)
	orphanComponentOrder := make([]string, 0)
	for _, criterion := range criteria {
		key := achievementEditorComponentKey(criterion.ComponentType, criterion.ComponentID)
		if _, real := realComponentKeys[key]; !real && len(criteriaByComponent[key]) == 0 {
			orphanComponentOrder = append(orphanComponentOrder, key)
		}
		criteriaByComponent[key] = append(criteriaByComponent[key], criterion)
	}
	return criteriaByComponent, orphanComponentOrder
}

func achievementEditorComponentKey(componentType uint8, componentID uint32) string {
	return fmt.Sprintf("%d:%d", componentType, componentID)
}

// A graph spans several tables. A concurrent publish must not mix versions
// between the parent, components, grants and revision used by the editor.
func (r *achievementEditorRepository) readDefinition(id uint32) (graph achievementEditorGraph, err error) {
	err = r.db.Transaction(func(tx *gorm.DB) error {
		var loadErr error
		graph, loadErr = newAchievementEditorRepository(tx).loadDefinition(id)
		return loadErr
	}, &sql.TxOptions{ReadOnly: true, Isolation: sql.LevelRepeatableRead})
	return graph, err
}

type achievementEditorSaved[T any] struct {
	Value    T
	Revision string
}

// Read back assigned IDs and hash the committed representation under the
// same authoring lock. Readback failures roll back the write as well.
func saveAchievementEditorSnapshot[T any](db *gorm.DB, id uint32, update func(*gorm.DB) error,
	read func(*achievementEditorRepository, uint32) (T, error), revision func(T) (string, error),
) (achievementEditorSaved[T], error) {
	var saved achievementEditorSaved[T]
	err := achievementEditorWithAdvisoryTransaction(db, achievementEditorAuthoringLock, 5, func(tx *gorm.DB) error {
		if err := update(tx); err != nil {
			return err
		}
		var err error
		saved.Value, err = read(newAchievementEditorRepository(tx), id)
		if err != nil {
			return err
		}
		saved.Revision, err = revision(saved.Value)
		return err
	})
	if err != nil {
		return achievementEditorSaved[T]{}, err
	}
	return saved, nil
}

// The editor can preserve a dual grant from an imported catalog, but must
// never silently turn it into a different grant or create duplicate delivery.
func validateAchievementGrantMembership(graph, stored achievementEditorGraph) error {
	dual := make(map[string]bool)
	for _, reward := range stored.Rewards {
		dual[reward.RewardID] = reward.AlsoAutomatic
	}
	mapped := make(map[string]bool)
	if graph.RewardSet != nil {
		for _, mapping := range graph.RewardSet.Mappings {
			mapped[mapping.RewardID] = true
		}
	}
	for i, reward := range graph.Rewards {
		if reward.AlsoAutomatic != (mapped[reward.RewardID] && dual[reward.RewardID]) {
			return achievementEditorFieldError(422, fmt.Sprintf("rewards.%d.also_automatic", i), "Preserve the imported automatic and selectable grant links.", nil)
		}
	}
	return nil
}

type achievementEditorIdentityGuard func(*gorm.DB, uint32) error

func (r *achievementEditorRepository) createDefinition(graph achievementEditorGraph, checkIdentity achievementEditorIdentityGuard) (achievementEditorSaved[achievementEditorGraph], error) {
	return saveAchievementEditorSnapshot(r.db, graph.ID, func(tx *gorm.DB) error {
		var count int64
		if err := tx.Table("achievements").Where("id = ?", graph.ID).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return operationalEditorConflict("Achievement %d already exists", graph.ID)
		}
		// Deleted definitions intentionally leave durable character state behind.
		// Check the split character database while the content authoring lock is
		// held so another editor cannot recreate this stable identity between the
		// guard and the content commit.
		if err := validateAchievementGrantMembership(graph, achievementEditorGraph{}); err != nil {
			return err
		}
		if err := checkIdentity(tx, graph.ID); err != nil {
			return err
		}
		validationContext, err := buildAchievementEditorValidationContext(tx, graph, false)
		if err != nil {
			return err
		}
		validation := validateAchievementEditorGraph(graph, validationContext)
		if !validation.Valid() {
			return achievementEditorValidationFailure{result: validation}
		}
		if err := insertAchievementEditorDefinition(tx, graph, true); err != nil {
			return err
		}
		return syncAchievementEditorGraph(tx, graph, false)
	}, (*achievementEditorRepository).loadDefinition, achievementEditorDefinitionRevision)
}

func (r *achievementEditorRepository) updateDefinition(graph achievementEditorGraph, expectedVersion *uint32, expectedRevision string) (achievementEditorSaved[achievementEditorGraph], error) {
	return saveAchievementEditorSnapshot(r.db, graph.ID, func(tx *gorm.DB) error {
		var current struct {
			ID      uint32
			Version uint32 `gorm:"column:version"`
		}
		if err := tx.Table("achievements").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id, version").Where("id = ?", graph.ID).Take(&current).Error; err != nil {
			return err
		}
		if expectedVersion != nil && current.Version != *expectedVersion {
			return achievementEditorFieldError(409, "expected_revision", "The achievement version changed. Reload before saving.", nil)
		}
		persisted, err := newAchievementEditorRepository(tx).loadDefinition(graph.ID)
		if err != nil {
			return err
		}
		currentRevision, err := achievementEditorDefinitionRevision(persisted)
		if err != nil {
			return err
		}
		if err := achievementEditorRequireRevision(expectedRevision, currentRevision, fmt.Sprintf("Achievement %d", graph.ID)); err != nil {
			return err
		}
		if graph.Version < current.Version {
			return achievementEditorFieldError(422, "version", "Version cannot be decreased", nil)
		}
		// Character state and reward ledgers survive while a definition is
		// disabled. Therefore unpublished edits to an existing identity still
		// require a version bump whenever its enabled runtime policy changes;
		// otherwise disable-edit-enable could silently reinterpret deployed state.
		if err := validateAchievementGrantMembership(graph, persisted); err != nil {
			return err
		}
		storedPolicy, err := achievementEditorRuntimePolicyRevision(persisted)
		if err != nil {
			return err
		}
		submittedPolicy, err := achievementEditorRuntimePolicyRevision(graph)
		if err != nil {
			return err
		}
		if storedPolicy != submittedPolicy && graph.Version <= current.Version {
			return achievementEditorFieldError(
				422,
				"version",
				"Runtime evaluation or reward policy changed; increment the version before saving",
				nil,
			)
		}
		validationContext, err := buildAchievementEditorValidationContext(tx, graph, true)
		if err != nil {
			return err
		}
		validation := validateAchievementEditorGraph(graph, validationContext)
		if !validation.Valid() {
			return achievementEditorValidationFailure{result: validation}
		}
		if err := insertAchievementEditorDefinition(tx, graph, false); err != nil {
			return err
		}
		return syncAchievementEditorGraph(tx, graph, true)
	}, (*achievementEditorRepository).loadDefinition, achievementEditorDefinitionRevision)
}

func insertAchievementEditorDefinition(tx *gorm.DB, graph achievementEditorGraph, create bool) error {
	values := map[string]interface{}{
		"name": graph.Name, "description": graph.Description, "icon_id": graph.IconID,
		"points": graph.Points, "has_reward": boolToTinyInt(graph.HasReward),
		"client_flag": graph.ClientFlag, "version": graph.Version,
		"reset_on_version_change": boolToTinyInt(graph.ResetOnVersionChange), "enabled": boolToTinyInt(graph.Enabled),
	}
	if create {
		values["id"] = graph.ID
		return tx.Table("achievements").Create(values).Error
	}
	result := tx.Table("achievements").Where("id = ?", graph.ID).Updates(values)
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		var count int64
		if err := tx.Table("achievements").Where("id = ?", graph.ID).Count(&count).Error; err != nil {
			return err
		}
		if count == 0 {
			return gorm.ErrRecordNotFound
		}
	}
	return nil
}

func syncAchievementEditorGraph(tx *gorm.DB, graph achievementEditorGraph, requireRetained bool) error {
	if err := syncAchievementEditorAssociations(tx, graph); err != nil {
		return err
	}
	if err := syncAchievementEditorComponents(tx, graph, requireRetained); err != nil {
		return err
	}
	if err := syncAchievementEditorRewards(tx, graph, requireRetained); err != nil {
		return err
	}
	return syncAchievementEditorRequirements(tx, graph)
}

func syncAchievementEditorAssociations(tx *gorm.DB, graph achievementEditorGraph) error {
	if err := tx.Table("achievement_category_associations").Where("achievement_id = ?", graph.ID).Delete(nil).Error; err != nil {
		return err
	}
	for _, association := range graph.Associations {
		row := map[string]interface{}{
			"category_id": association.CategoryID, "sequence": association.Sequence,
			"achievement_id": graph.ID, "display_text": association.DisplayText,
		}
		if err := tx.Table("achievement_category_associations").Create(row).Error; err != nil {
			return err
		}
	}
	return nil
}

func syncAchievementEditorComponents(tx *gorm.DB, graph achievementEditorGraph, requireRetained bool) error {
	componentsToPersist := make([]achievementEditorComponent, 0, len(graph.Components))
	for index, component := range graph.Components {
		if component.RecoveryOnly {
			switch component.RecoveryAction {
			case achievementEditorRecoveryActionRestore:
				componentsToPersist = append(componentsToPersist, component)
			case achievementEditorRecoveryActionDelete:
				// The transaction deletes the old orphan rows below and deliberately
				// does not recreate either the missing component or its criteria.
			default:
				return achievementEditorFieldError(422, fmt.Sprintf("components.%d.recovery_action", index), "An unresolved recovery-only component cannot be saved", nil)
			}
			continue
		}
		if component.RecoveryAction != "" {
			return achievementEditorFieldError(422, fmt.Sprintf("components.%d.recovery_action", index), "Recovery actions are valid only for server-identified orphan criteria", nil)
		}
		componentsToPersist = append(componentsToPersist, component)
	}

	type identity struct {
		ComponentType uint8  `gorm:"column:component_type"`
		ComponentID   uint32 `gorm:"column:component_id"`
	}
	existingRows := make([]identity, 0)
	if err := tx.Table("achievement_components").Clauses(clause.Locking{Strength: "UPDATE"}).
		Select("component_type, component_id").Where("achievement_id = ?", graph.ID).Scan(&existingRows).Error; err != nil {
		return err
	}
	if requireRetained {
		submitted := make(map[string]bool)
		for _, component := range componentsToPersist {
			submitted[achievementEditorComponentKey(component.ComponentType, component.ComponentID)] = true
		}
		for _, row := range existingRows {
			if !submitted[achievementEditorComponentKey(row.ComponentType, row.ComponentID)] {
				return achievementEditorFieldError(
					422, "components",
					fmt.Sprintf("Persisted component %d:%d cannot be removed; disable all of its criteria to retire it safely", row.ComponentType, row.ComponentID),
					nil,
				)
			}
		}
	}

	sharedComponents := make(map[uint32]bool)
	for index, component := range componentsToPersist {
		var sharedCount int64
		if err := tx.Table("achievement_components").Where("component_id = ? AND achievement_id <> ?", component.ComponentID, graph.ID).
			Count(&sharedCount).Error; err != nil {
			return err
		}
		if sharedCount == 0 {
			continue
		}
		var stored struct {
			RequiredCount uint32 `gorm:"column:required_count"`
		}
		sharedComponents[component.ComponentID] = true
		if err := tx.Table("achievement_associations").Clauses(clause.Locking{Strength: "UPDATE"}).
			Where("component_id = ?", component.ComponentID).Limit(1).Find(&stored).Error; err != nil {
			return err
		}
		// The optional global count has the same default as loadDefinition.
		if stored.RequiredCount == 0 {
			stored.RequiredCount = 1
		}
		if stored.RequiredCount != component.PresentationCount {
			return achievementEditorFieldError(
				422, fmt.Sprintf("components.%d.presentation_count", index),
				fmt.Sprintf("Component ID %d is shared and its global presentation count is %d", component.ComponentID, stored.RequiredCount), nil,
			)
		}
	}
	if err := tx.Table("achievement_criteria").Where("achievement_id = ?", graph.ID).Delete(nil).Error; err != nil {
		return err
	}
	if err := tx.Table("achievement_components").Where("achievement_id = ?", graph.ID).Delete(nil).Error; err != nil {
		return err
	}
	for _, component := range componentsToPersist {
		componentRow := map[string]interface{}{
			"achievement_id": graph.ID, "component_type": component.ComponentType,
			"sequence": component.Sequence, "component_id": component.ComponentID,
			"name": component.Name, "description": component.Description,
		}
		if err := tx.Table("achievement_components").Create(componentRow).Error; err != nil {
			return err
		}
		if !sharedComponents[component.ComponentID] {
			countRow := map[string]interface{}{"component_id": component.ComponentID, "required_count": component.PresentationCount}
			if err := tx.Table("achievement_associations").Clauses(clause.OnConflict{
				Columns:   []clause.Column{{Name: "component_id"}},
				DoUpdates: clause.AssignmentColumns([]string{"required_count"}),
			}).Create(countRow).Error; err != nil {
				return err
			}
		}
		for _, criterion := range component.Criteria {
			criterionRow := map[string]interface{}{
				"achievement_id": graph.ID, "component_type": component.ComponentType,
				"component_sequence": component.Sequence, "component_id": component.ComponentID,
				"event_type": criterion.EventType, "progress_mode": criterion.ProgressMode,
				"behavior": criterion.Behavior, "target_id": criterion.TargetID,
				"target_id2": criterion.TargetID2, "target_value": criterion.TargetValue,
				"required_count": criterion.RequiredCount, "enabled": boolToTinyInt(criterion.Enabled),
			}
			if err := tx.Table("achievement_criteria").Create(criterionRow).Error; err != nil {
				return err
			}
		}
	}
	return nil
}

func syncAchievementEditorRewards(tx *gorm.DB, graph achievementEditorGraph, requireRetained bool) error {
	type sourceRow struct {
		RewardSetID uint32 `gorm:"column:reward_set_id"`
		Enabled     bool   `gorm:"column:enabled"`
	}
	var existingSource sourceRow
	sourceResult := tx.Table("reward_sources").Clauses(clause.Locking{Strength: "UPDATE"}).
		Select("reward_set_id, enabled").
		Where("source_type = ? AND source_id = ?", achievementEditorRewardSourceType, graph.ID).
		Take(&existingSource)
	hasExistingSet := sourceResult.Error == nil
	if sourceResult.Error != nil && !errors.Is(sourceResult.Error, gorm.ErrRecordNotFound) {
		return sourceResult.Error
	}
	if requireRetained && hasExistingSet && graph.RewardSet == nil {
		return achievementEditorFieldError(422, "reward_set", "A persisted selectable reward source cannot be removed; disable its source mapping to retire it safely", nil)
	}
	if graph.RewardSet != nil && hasExistingSet && graph.RewardSet.RewardSetID != existingSource.RewardSetID {
		return achievementEditorFieldError(422, "reward_set.reward_set_id", "The stable reward-set ID cannot be changed", nil)
	}

	existingRewards, err := achievementEditorLoadSourceRewardCatalog(tx, graph.ID, existingSource.RewardSetID)
	if err != nil {
		return err
	}
	submittedRewards := make(map[string]achievementEditorReward, len(graph.Rewards))
	for index, reward := range graph.Rewards {
		if reward.RewardID == "" {
			continue
		}
		if _, duplicate := submittedRewards[reward.RewardID]; duplicate {
			return achievementEditorFieldError(422, fmt.Sprintf("rewards.%d.reward_id", index), "Reward IDs must be unique in one definition graph", nil)
		}
		submittedRewards[reward.RewardID] = reward
		if requireRetained {
			if _, owned := existingRewards[reward.RewardID]; !owned {
				return achievementEditorFieldError(422, fmt.Sprintf("rewards.%d.reward_id", index), "This editor cannot adopt an existing provider-independent reward; clone it into a new reward ID instead", nil)
			}
		}
	}
	if requireRetained {
		for rewardID := range existingRewards {
			if _, retained := submittedRewards[rewardID]; !retained {
				return achievementEditorFieldError(422, "rewards", "Persisted reward "+rewardID+" cannot be removed; disable it to preserve retry and history semantics", nil)
			}
		}
	}

	var persistedSet *achievementEditorRewardSet
	setShared := false
	if hasExistingSet {
		loaded, err := achievementEditorLoadRewardSetCatalog(tx, existingSource.RewardSetID)
		if err != nil {
			return err
		}
		persistedSet = &loaded
		var otherSources int64
		if err := tx.Table("reward_sources").Where(
			"reward_set_id = ? AND NOT (source_type = ? AND source_id = ?)",
			existingSource.RewardSetID, achievementEditorRewardSourceType, graph.ID,
		).Count(&otherSources).Error; err != nil {
			return err
		}
		setShared = otherSources > 0
		if graph.RewardSet != nil {
			if err := achievementEditorRequireRetainedRewardOptions(*persistedSet, *graph.RewardSet); err != nil {
				return err
			}
			if setShared && !achievementEditorRewardSetCatalogEqual(*persistedSet, *graph.RewardSet) {
				return achievementEditorFieldError(422, "reward_set", "This provider-independent reward set is linked by another source; clone/detach it before changing its catalog content", nil)
			}
		}
	}

	for rewardID, submitted := range submittedRewards {
		persisted, exists := existingRewards[rewardID]
		if !exists || achievementEditorRewardCatalogEqual(persisted, submitted) {
			continue
		}
		if setShared && persistedSet != nil {
			for _, mapping := range persistedSet.Mappings {
				if mapping.RewardID == rewardID {
					return achievementEditorFieldError(422, "rewards", "Reward "+rewardID+" belongs to a set linked by another source; clone/detach the set before changing the grant definition", nil)
				}
			}
		}
		shared, err := achievementEditorRewardUsedOutsideSource(tx, rewardID, graph.ID, existingSource.RewardSetID)
		if err != nil {
			return err
		}
		if shared {
			return achievementEditorFieldError(422, "rewards", "Reward "+rewardID+" is used by another source or reward set; clone it before changing the provider-independent grant definition", nil)
		}
	}

	resolvedRewardIDs := make(map[string]string, len(graph.Rewards)*2)
	for index, reward := range graph.Rewards {
		amount, err := strconv.ParseUint(reward.Amount, 10, 64)
		if err != nil || amount == 0 {
			return achievementEditorFieldError(422, fmt.Sprintf("rewards.%d.amount", index), "Reward amount must be a positive unsigned 64-bit integer", nil)
		}
		var rewardID string
		persisted, persistedReward := existingRewards[reward.RewardID]
		if reward.RewardID == "" || !persistedReward {
			rewardID, err = achievementEditorInsertReward(tx, reward)
		} else if achievementEditorRewardCatalogEqual(persisted, reward) {
			rewardID = reward.RewardID
		} else {
			rewardID = reward.RewardID
			err = tx.Table("rewards").Where("reward_id = ?", rewardID).Updates(map[string]interface{}{
				"reward_type": reward.RewardType, "reward_data_id": reward.RewardDataID,
				"amount": reward.Amount, "description": reward.Description, "enabled": boolToTinyInt(reward.Enabled),
			}).Error
		}
		if err != nil {
			return err
		}
		resolvedRewardIDs[fmt.Sprintf("@%d", index)] = rewardID
		if reward.RewardID != "" {
			resolvedRewardIDs[reward.RewardID] = rewardID
		}
	}

	if err := tx.Table("reward_source_entries").Clauses(clause.Locking{Strength: "UPDATE"}).Where(
		"source_type = ? AND source_id = ?", achievementEditorRewardSourceType, graph.ID,
	).Delete(nil).Error; err != nil {
		return err
	}
	if err := tx.Table("reward_sources").Where(
		"source_type = ? AND source_id = ?", achievementEditorRewardSourceType, graph.ID,
	).Delete(nil).Error; err != nil {
		return err
	}

	setID := uint32(0)
	mappedRewardIDs := make(map[string]struct{})
	if graph.RewardSet != nil {
		setID = graph.RewardSet.RewardSetID
		if setID == 0 {
			setID, err = achievementEditorAllocateUint32(tx, "reward_sets", "reward_set_id")
			if err != nil {
				return err
			}
		}
		if !hasExistingSet {
			var occupied int64
			if err := tx.Table("reward_sets").Where("reward_set_id = ?", setID).Count(&occupied).Error; err != nil {
				return err
			}
			if occupied > 0 {
				return achievementEditorFieldError(422, "reward_set.reward_set_id", "Existing shared reward sets cannot be attached implicitly; clone into a new set ID", nil)
			}
		}
		if !setShared {
			setRow := map[string]interface{}{"reward_set_id": setID, "title": graph.RewardSet.Title, "enabled": boolToTinyInt(graph.RewardSet.Enabled)}
			if hasExistingSet {
				if err := tx.Table("reward_sets").Where("reward_set_id = ?", setID).Updates(setRow).Error; err != nil {
					return err
				}
				if err := tx.Table("reward_option_entries").Where("reward_set_id = ?", setID).Delete(nil).Error; err != nil {
					return err
				}
			} else if err := tx.Table("reward_sets").Create(setRow).Error; err != nil {
				return err
			}
			for _, option := range graph.RewardSet.Options {
				optionRow := map[string]interface{}{
					"reward_set_id": setID, "option_id": option.OptionID, "sequence": option.Sequence,
					"label": option.Label, "common_to_all": boolToTinyInt(option.CommonToAll),
					"flags": option.Flags, "enabled": boolToTinyInt(option.Enabled),
				}
				if err := tx.Table("reward_options").Clauses(clause.OnConflict{
					Columns:   []clause.Column{{Name: "reward_set_id"}, {Name: "option_id"}},
					DoUpdates: clause.AssignmentColumns([]string{"sequence", "label", "common_to_all", "flags", "enabled"}),
				}).Create(optionRow).Error; err != nil {
					return err
				}
			}
			for _, mapping := range graph.RewardSet.Mappings {
				resolvedID := resolvedRewardIDs[mapping.RewardID]
				if resolvedID == "" {
					return achievementEditorFieldError(422, "reward_set.mappings", "A reward mapping references an unsaved reward", nil)
				}
				mappedRewardIDs[resolvedID] = struct{}{}
				entry := map[string]interface{}{
					"reward_set_id": setID, "option_id": mapping.OptionID,
					"sequence": mapping.Sequence, "reward_id": resolvedID,
				}
				if err := tx.Table("reward_option_entries").Create(entry).Error; err != nil {
					return err
				}
			}
		} else {
			for _, mapping := range graph.RewardSet.Mappings {
				resolvedID := resolvedRewardIDs[mapping.RewardID]
				if resolvedID != "" {
					mappedRewardIDs[resolvedID] = struct{}{}
				}
			}
		}
		if err := tx.Table("reward_sources").Create(map[string]interface{}{
			"source_type": achievementEditorRewardSourceType, "source_id": graph.ID,
			"reward_set_id": setID, "enabled": boolToTinyInt(graph.RewardSet.SourceEnabled),
		}).Error; err != nil {
			return err
		}
	}

	for index, reward := range graph.Rewards {
		resolvedID := resolvedRewardIDs[reward.RewardID]
		if reward.RewardID == "" {
			resolvedID = resolvedRewardIDs[fmt.Sprintf("@%d", index)]
		}
		if _, selectable := mappedRewardIDs[resolvedID]; selectable && !reward.AlsoAutomatic {
			continue
		}
		if err := tx.Table("reward_source_entries").Create(map[string]interface{}{
			"source_type": achievementEditorRewardSourceType, "source_id": graph.ID,
			"sequence": reward.Sequence, "reward_id": resolvedID,
		}).Error; err != nil {
			return err
		}
	}
	return nil
}

func achievementEditorLoadSourceRewardCatalog(tx *gorm.DB, sourceID uint32, rewardSetID uint32) (map[string]achievementEditorReward, error) {
	ids := make([]string, 0)
	if err := tx.Table("reward_source_entries").Clauses(clause.Locking{Strength: "UPDATE"}).Where(
		"source_type = ? AND source_id = ?", achievementEditorRewardSourceType, sourceID,
	).Pluck("reward_id", &ids).Error; err != nil {
		return nil, err
	}
	if rewardSetID != 0 {
		selectableIDs := make([]string, 0)
		if err := tx.Table("reward_option_entries").Clauses(clause.Locking{Strength: "UPDATE"}).Where("reward_set_id = ?", rewardSetID).
			Pluck("reward_id", &selectableIDs).Error; err != nil {
			return nil, err
		}
		ids = append(ids, selectableIDs...)
	}
	result := make(map[string]achievementEditorReward, len(ids))
	if len(ids) == 0 {
		return result, nil
	}
	rows := make([]achievementEditorReward, 0, len(ids))
	if err := tx.Table("rewards").Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("reward_id IN ?", ids).Scan(&rows).Error; err != nil {
		return nil, err
	}
	for _, row := range rows {
		result[row.RewardID] = row
	}
	return result, nil
}

func achievementEditorLoadRewardSetCatalog(tx *gorm.DB, rewardSetID uint32) (achievementEditorRewardSet, error) {
	set := achievementEditorRewardSet{
		Options:  make([]achievementEditorRewardOption, 0),
		Mappings: make([]achievementEditorRewardMapping, 0),
	}
	if err := tx.Table("reward_sets").Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("reward_set_id = ?", rewardSetID).Take(&set).Error; err != nil {
		return set, err
	}
	if err := tx.Table("reward_options").Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("reward_set_id = ?", rewardSetID).Order("sequence, option_id").Scan(&set.Options).Error; err != nil {
		return set, err
	}
	if err := tx.Table("reward_option_entries").Clauses(clause.Locking{Strength: "UPDATE"}).
		Where("reward_set_id = ?", rewardSetID).Order("option_id, sequence, reward_id").Scan(&set.Mappings).Error; err != nil {
		return set, err
	}
	return set, nil
}

func achievementEditorRequireRetainedRewardOptions(persisted achievementEditorRewardSet, submitted achievementEditorRewardSet) error {
	submittedIDs := make(map[uint32]struct{}, len(submitted.Options))
	for _, option := range submitted.Options {
		submittedIDs[option.OptionID] = struct{}{}
	}
	for _, option := range persisted.Options {
		if _, retained := submittedIDs[option.OptionID]; !retained {
			return achievementEditorFieldError(
				422, "reward_set.options",
				fmt.Sprintf("Persisted option %d cannot be removed; disable it to preserve claimed-selection history", option.OptionID), nil,
			)
		}
	}
	return nil
}

func achievementEditorRewardCatalogEqual(left achievementEditorReward, right achievementEditorReward) bool {
	return left.RewardType == right.RewardType &&
		left.RewardDataID == right.RewardDataID &&
		left.Amount == right.Amount &&
		left.Description == right.Description &&
		left.Enabled == right.Enabled
}

func achievementEditorRewardSetCatalogEqual(left achievementEditorRewardSet, right achievementEditorRewardSet) bool {
	if left.RewardSetID != right.RewardSetID || left.Title != right.Title || left.Enabled != right.Enabled ||
		len(left.Options) != len(right.Options) || len(left.Mappings) != len(right.Mappings) {
		return false
	}
	leftOptions := make(map[uint32]achievementEditorRewardOption, len(left.Options))
	for _, option := range left.Options {
		option.RewardSetID = 0
		leftOptions[option.OptionID] = option
	}
	for _, option := range right.Options {
		option.RewardSetID = 0
		if stored, found := leftOptions[option.OptionID]; !found || stored != option {
			return false
		}
	}
	leftMappings := make(map[string]achievementEditorRewardMapping, len(left.Mappings))
	for _, mapping := range left.Mappings {
		mapping.RewardSetID = 0
		leftMappings[fmt.Sprintf("%d:%s", mapping.OptionID, mapping.RewardID)] = mapping
	}
	for _, mapping := range right.Mappings {
		mapping.RewardSetID = 0
		key := fmt.Sprintf("%d:%s", mapping.OptionID, mapping.RewardID)
		if stored, found := leftMappings[key]; !found || stored != mapping {
			return false
		}
	}
	return true
}

func achievementEditorRewardUsedOutsideSource(tx *gorm.DB, rewardID string, sourceID uint32, rewardSetID uint32) (bool, error) {
	var sourceUses int64
	if err := tx.Table("reward_source_entries").Where(
		"reward_id = ? AND NOT (source_type = ? AND source_id = ?)", rewardID, achievementEditorRewardSourceType, sourceID,
	).Count(&sourceUses).Error; err != nil {
		return false, err
	}
	if sourceUses > 0 {
		return true, nil
	}
	query := tx.Table("reward_option_entries").Where("reward_id = ?", rewardID)
	if rewardSetID != 0 {
		query = query.Where("reward_set_id <> ?", rewardSetID)
	}
	var optionUses int64
	if err := query.Count(&optionUses).Error; err != nil {
		return false, err
	}
	return optionUses > 0, nil
}

func achievementEditorInsertReward(tx *gorm.DB, reward achievementEditorReward) (string, error) {
	type rewardInsert struct {
		RewardID     uint32 `gorm:"column:reward_id;primaryKey;autoIncrement"`
		RewardType   uint8  `gorm:"column:reward_type"`
		RewardDataID uint32 `gorm:"column:reward_data_id"`
		Amount       string `gorm:"column:amount"`
		Description  string `gorm:"column:description"`
		Enabled      uint8  `gorm:"column:enabled"`
	}
	row := rewardInsert{
		RewardType: reward.RewardType, RewardDataID: reward.RewardDataID,
		Amount: reward.Amount, Description: reward.Description,
		Enabled: boolToTinyInt(reward.Enabled),
	}
	if reward.RewardID != "" {
		parsed, err := strconv.ParseUint(reward.RewardID, 10, 32)
		if err != nil || parsed == 0 {
			return "", achievementEditorFieldError(422, "rewards.reward_id", "Reward ID must be a positive unsigned 32-bit integer", nil)
		}
		row.RewardID = uint32(parsed)
	}
	if err := tx.Table("rewards").Create(&row).Error; err != nil {
		return "", err
	}
	return strconv.FormatUint(uint64(row.RewardID), 10), nil
}

func syncAchievementEditorRequirements(tx *gorm.DB, graph achievementEditorGraph) error {
	if err := tx.Table("achievement_cast_requirements").Where("achievement_id = ?", graph.ID).Delete(nil).Error; err != nil {
		return err
	}
	for _, restriction := range graph.Requirements {
		row := map[string]interface{}{
			"restriction_id": restriction.RestrictionID, "achievement_id": graph.ID,
			"requires_completed": boolToTinyInt(restriction.RequiresCompleted),
		}
		if err := tx.Table("achievement_cast_requirements").Create(row).Error; err != nil {
			return err
		}
	}
	return nil
}

func achievementEditorAllocateUint32(tx *gorm.DB, table string, column string) (uint32, error) {
	allowed := map[string]string{
		"achievements:id":           "achievements:id",
		"achievement_categories:id": "achievement_categories:id",
		"reward_sets:reward_set_id": "reward_sets:reward_set_id",
	}
	if allowed[table+":"+column] == "" {
		return 0, errors.New("unsupported achievement identity allocation")
	}
	var result struct {
		Next uint64 `gorm:"column:next_id"`
	}
	query := fmt.Sprintf("SELECT COALESCE(MAX(`%s`), 0) + 1 AS next_id FROM `%s` FOR UPDATE", column, table)
	if err := tx.Raw(query).Scan(&result).Error; err != nil {
		return 0, err
	}
	if result.Next == 0 || result.Next > uint64(^uint32(0)) {
		return 0, errors.New("no unsigned 32-bit achievement identity remains")
	}
	return uint32(result.Next), nil
}

func (r *achievementEditorRepository) cloneDefinition(sourceID uint32, newID uint32, name string, expectedRevision string, checkIdentity achievementEditorIdentityGuard) (achievementEditorSaved[achievementEditorGraph], error) {
	return saveAchievementEditorSnapshot(r.db, newID, func(tx *gorm.DB) error {
		var sourceLock struct {
			ID uint32
		}
		if err := tx.Table("achievements").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id").Where("id = ?", sourceID).Take(&sourceLock).Error; err != nil {
			return err
		}
		txRepository := newAchievementEditorRepository(tx)
		graph, err := txRepository.loadDefinition(sourceID)
		if err != nil {
			return err
		}
		sourceRevision, err := achievementEditorDefinitionRevision(graph)
		if err != nil {
			return err
		}
		if err := achievementEditorRequireRevision(expectedRevision, sourceRevision, fmt.Sprintf("Achievement %d", sourceID)); err != nil {
			return err
		}
		if newID == 0 {
			return achievementEditorFieldError(422, "new_id", "Choose a positive stable ID.", nil)
		}
		var duplicate int64
		if err := tx.Table("achievements").Where("id = ?", newID).Count(&duplicate).Error; err != nil {
			return err
		}
		if duplicate > 0 {
			return operationalEditorConflict("Achievement %d already exists", newID)
		}
		if err := checkIdentity(tx, newID); err != nil {
			return err
		}

		graph.ID = newID
		graph.Enabled = false
		graph.Version = 0
		if strings.TrimSpace(name) == "" {
			graph.Name = strings.TrimSpace(graph.Name + " (Copy)")
		} else {
			graph.Name = strings.TrimSpace(name)
		}
		graph.Requirements = make([]achievementEditorCastRequirement, 0)
		for associationIndex := range graph.Associations {
			graph.Associations[associationIndex].AchievementID = newID
		}
		for componentIndex := range graph.Components {
			graph.Components[componentIndex].AchievementID = newID
			for criterionIndex := range graph.Components[componentIndex].Criteria {
				criterion := &graph.Components[componentIndex].Criteria[criterionIndex]
				criterion.ID = ""
				criterion.AchievementID = newID
			}
		}

		// Preserve option semantics while allocating fresh canonical grant IDs.
		mappingByOldReward := make(map[string]achievementEditorRewardMapping)
		if graph.RewardSet != nil {
			for _, mapping := range graph.RewardSet.Mappings {
				mappingByOldReward[mapping.RewardID] = mapping
			}
			graph.RewardSet.RewardSetID = 0
			graph.RewardSet.Mappings = make([]achievementEditorRewardMapping, 0)
			graph.RewardSet.Shared = false
			graph.RewardSet.SourceCount = 0
			for optionIndex := range graph.RewardSet.Options {
				graph.RewardSet.Options[optionIndex].RewardSetID = 0
			}
		}
		for rewardIndex := range graph.Rewards {
			oldID := graph.Rewards[rewardIndex].RewardID
			graph.Rewards[rewardIndex].RewardID = ""
			if graph.RewardSet != nil {
				if mapping, ok := mappingByOldReward[oldID]; ok {
					graph.RewardSet.Mappings = append(graph.RewardSet.Mappings, achievementEditorRewardMapping{
						OptionID: mapping.OptionID, Sequence: mapping.Sequence,
						RewardID: fmt.Sprintf("@%d", rewardIndex),
					})
				}
			}
		}
		validationContext, err := buildAchievementEditorValidationContext(tx, graph, false)
		if err != nil {
			return err
		}
		validation := validateAchievementEditorGraph(graph, validationContext)
		if !validation.Valid() {
			return achievementEditorFieldError(422, "graph", "The cloned definition failed authoritative validation", validation.Findings)
		}
		if err := insertAchievementEditorDefinition(tx, graph, true); err != nil {
			return err
		}
		return syncAchievementEditorGraph(tx, graph, false)
	}, (*achievementEditorRepository).loadDefinition, achievementEditorDefinitionRevision)
}

func achievementEditorRequireUnusedDurableIdentity(id uint32, exists func(string) (bool, error)) error {
	for _, table := range achievementEditorDurableCharacterStateTables {
		found, err := exists(table)
		if err != nil {
			return fmt.Errorf("verify durable character state in %s for achievement %d: %w", table, id, err)
		}
		if found {
			return operationalEditorConflict(
				"Achievement ID %d cannot be reused because durable character state remains in %s; choose a new, never-used stable ID",
				id,
				table,
			)
		}
	}
	return nil
}

func achievementEditorRejectDurableIdentityReuse(characterDB *gorm.DB, id uint32) error {
	if characterDB == nil {
		return fmt.Errorf("verify durable character state for achievement %d: character database is unavailable", id)
	}
	return achievementEditorRequireUnusedDurableIdentity(id, func(table string) (bool, error) {
		var marker uint8
		query := characterDB.Table(table).
			Select("1").
			Where("achievement_id = ?", id).
			Limit(1).
			Scan(&marker)
		return query.RowsAffected > 0, query.Error
	})
}

func (r *achievementEditorRepository) deleteDefinition(id uint32, expectedRevision string, retire achievementEditorIdentityGuard) error {
	return achievementEditorWithAdvisoryTransaction(r.db, achievementEditorAuthoringLock, 5, func(tx *gorm.DB) error {
		var existing struct{ ID uint32 }
		if err := tx.Table("achievements").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id").Where("id = ?", id).Take(&existing).Error; err != nil {
			return err
		}
		persisted, err := newAchievementEditorRepository(tx).loadDefinition(id)
		if err != nil {
			return err
		}
		currentRevision, err := achievementEditorDefinitionRevision(persisted)
		if err != nil {
			return err
		}
		if err := achievementEditorRequireRevision(expectedRevision, currentRevision, fmt.Sprintf("Achievement %d", id)); err != nil {
			return err
		}
		var dependent struct {
			AchievementID uint32 `gorm:"column:achievement_id"`
		}
		result := tx.Table("achievement_criteria").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("achievement_id").
			Where("event_type = ? AND target_id = ? AND achievement_id <> ?", 11, id, id).
			Limit(1).Take(&dependent)
		if result.Error == nil {
			return operationalEditorConflict("Achievement %d is required by achievement %d", id, dependent.AchievementID)
		}
		if result.Error != nil && !errors.Is(result.Error, gorm.ErrRecordNotFound) {
			return result.Error
		}
		// Provider-independent reward definitions and sets may be shared with
		// achievements, tasks, or future providers. Deleting a definition removes
		// only this achievement's source mappings and deliberately preserves the
		// global catalog rows for other users and historical ledgers.
		if err := tx.Table("reward_source_entries").Where(
			"source_type = ? AND source_id = ?", achievementEditorRewardSourceType, id,
		).Delete(nil).Error; err != nil {
			return err
		}
		if err := tx.Table("reward_sources").Where(
			"source_type = ? AND source_id = ?", achievementEditorRewardSourceType, id,
		).Delete(nil).Error; err != nil {
			return err
		}
		for _, table := range []string{
			"achievement_cast_requirements", "achievement_category_associations",
			"achievement_criteria", "achievement_components",
		} {
			if err := tx.Table(table).Where("achievement_id = ?", id).Delete(nil).Error; err != nil {
				return err
			}
		}
		// achievement_associations is deliberately preserved: component IDs
		// are global presentation identities and orphan history must remain legible.
		if err := tx.Table("achievements").Where("id = ?", id).Delete(nil).Error; err != nil {
			return err
		}
		// Reserve before committing the delete. A lost connection can leave
		// an extra reservation, never a deleted ID free to take on new meaning.
		return retire(tx, id)
	})
}

func (r *achievementEditorRepository) listCategories() ([]achievementEditorCategory, error) {
	rows := make([]achievementEditorCategory, 0)
	if err := r.db.Table("achievement_categories category").Select(`
		category.id, category.parent_id, category.sequence, category.name,
		category.description, category.icon,
		(SELECT COUNT(*) FROM achievement_category_associations association WHERE association.category_id = category.id) AS association_count,
		(SELECT COUNT(*) FROM achievement_categories child WHERE child.parent_id = category.id) AS children_count
	`).Order("category.parent_id, category.sequence, category.id").Scan(&rows).Error; err != nil {
		return nil, err
	}
	return achievementEditorOrderCategories(rows), nil
}

func achievementEditorOrderCategories(rows []achievementEditorCategory) []achievementEditorCategory {
	children := make(map[uint32][]achievementEditorCategory)
	for _, row := range rows {
		children[row.ParentID] = append(children[row.ParentID], row)
	}
	ordered := make([]achievementEditorCategory, 0, len(rows))
	visited := make(map[uint32]bool)
	var walk func(uint32, int)
	walk = func(parentID uint32, depth int) {
		for _, row := range children[parentID] {
			if visited[row.ID] {
				continue
			}
			visited[row.ID] = true
			row.Depth = depth
			ordered = append(ordered, row)
			walk(row.ID, depth+1)
		}
	}
	walk(0, 0)
	for _, row := range rows {
		if visited[row.ID] {
			continue
		}
		row.Depth = 0
		ordered = append(ordered, row)
		visited[row.ID] = true
		walk(row.ID, 1)
	}
	return ordered
}

func (r *achievementEditorRepository) loadCategory(id uint32) (achievementEditorCategory, error) {
	var category achievementEditorCategory
	err := r.db.Table("achievement_categories").Where("id = ?", id).Take(&category).Error
	return category, err
}

func (r *achievementEditorRepository) createCategory(category achievementEditorCategory) (achievementEditorSaved[achievementEditorCategory], error) {
	return saveAchievementEditorSnapshot(r.db, category.ID, func(tx *gorm.DB) error {
		var count int64
		if err := tx.Table("achievement_categories").Where("id = ?", category.ID).Count(&count).Error; err != nil {
			return err
		}
		if count > 0 {
			return operationalEditorConflict("Achievement category %d already exists", category.ID)
		}
		validationContext, err := buildAchievementEditorCategoryValidationContext(tx, category, false)
		if err != nil {
			return err
		}
		validation := validateAchievementEditorCategory(category, validationContext)
		if !validation.Valid() {
			return achievementEditorValidationFailure{result: validation}
		}
		if err := achievementEditorAssertCategoryParent(tx, category.ID, category.ParentID); err != nil {
			return err
		}
		return tx.Table("achievement_categories").Create(map[string]interface{}{
			"id": category.ID, "parent_id": category.ParentID, "sequence": category.Sequence,
			"name": category.Name, "description": category.Description, "icon": category.Icon,
		}).Error
	}, (*achievementEditorRepository).loadCategory, achievementEditorCategoryRevision)
}

func (r *achievementEditorRepository) updateCategory(category achievementEditorCategory, expectedParentID *uint32, expectedRevision string) (achievementEditorSaved[achievementEditorCategory], error) {
	return saveAchievementEditorSnapshot(r.db, category.ID, func(tx *gorm.DB) error {
		var current struct {
			ID       uint32
			ParentID uint32 `gorm:"column:parent_id"`
		}
		if err := tx.Table("achievement_categories").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id, parent_id").Where("id = ?", category.ID).Take(&current).Error; err != nil {
			return err
		}
		if expectedParentID != nil && current.ParentID != *expectedParentID {
			return achievementEditorFieldError(409, "expected_revision", "The category parent changed. Reload before saving.", nil)
		}
		persisted, err := newAchievementEditorRepository(tx).loadCategory(category.ID)
		if err != nil {
			return err
		}
		currentRevision, err := achievementEditorCategoryRevision(persisted)
		if err != nil {
			return err
		}
		if err := achievementEditorRequireRevision(expectedRevision, currentRevision, fmt.Sprintf("Category %d", category.ID)); err != nil {
			return err
		}
		validationContext, err := buildAchievementEditorCategoryValidationContext(tx, category, true)
		if err != nil {
			return err
		}
		validation := validateAchievementEditorCategory(category, validationContext)
		if !validation.Valid() {
			return achievementEditorValidationFailure{result: validation}
		}
		if err := achievementEditorAssertCategoryParent(tx, category.ID, category.ParentID); err != nil {
			return err
		}
		return tx.Table("achievement_categories").Where("id = ?", category.ID).Updates(map[string]interface{}{
			"parent_id": category.ParentID, "sequence": category.Sequence, "name": category.Name,
			"description": category.Description, "icon": category.Icon,
		}).Error
	}, (*achievementEditorRepository).loadCategory, achievementEditorCategoryRevision)
}

func achievementEditorAssertCategoryParent(tx *gorm.DB, categoryID uint32, parentID uint32) error {
	rows := make([]struct {
		ID       uint32
		ParentID uint32 `gorm:"column:parent_id"`
	}, 0)
	if err := tx.Table("achievement_categories").Clauses(clause.Locking{Strength: "UPDATE"}).
		Select("id, parent_id").Scan(&rows).Error; err != nil {
		return err
	}
	parents := make(map[uint32]uint32)
	for _, row := range rows {
		parents[row.ID] = row.ParentID
	}
	if parentID != 0 {
		if _, exists := parents[parentID]; !exists {
			return achievementEditorFieldError(422, "parent_id", "The selected parent category does not exist", nil)
		}
	}
	parents[categoryID] = parentID
	seen := make(map[uint32]bool)
	for cursor := categoryID; cursor != 0; cursor = parents[cursor] {
		if seen[cursor] {
			return achievementEditorFieldError(422, "parent_id", "The selected parent would create a category cycle", nil)
		}
		seen[cursor] = true
		if cursor != categoryID {
			if _, exists := parents[cursor]; !exists {
				return achievementEditorFieldError(422, "parent_id", fmt.Sprintf("Category hierarchy references missing category %d", cursor), nil)
			}
		}
	}
	return nil
}

func (r *achievementEditorRepository) deleteCategory(id uint32, expectedRevision string) error {
	return achievementEditorWithAdvisoryTransaction(r.db, achievementEditorAuthoringLock, 5, func(tx *gorm.DB) error {
		var current struct{ ID uint32 }
		if err := tx.Table("achievement_categories").Clauses(clause.Locking{Strength: "UPDATE"}).
			Select("id").Where("id = ?", id).Take(&current).Error; err != nil {
			return err
		}
		persisted, err := newAchievementEditorRepository(tx).loadCategory(id)
		if err != nil {
			return err
		}
		currentRevision, err := achievementEditorCategoryRevision(persisted)
		if err != nil {
			return err
		}
		if err := achievementEditorRequireRevision(expectedRevision, currentRevision, fmt.Sprintf("Category %d", id)); err != nil {
			return err
		}
		var children int64
		if err := tx.Table("achievement_categories").Where("parent_id = ?", id).Count(&children).Error; err != nil {
			return err
		}
		if children > 0 {
			return operationalEditorConflict("Move or delete this category's children first")
		}
		var associations int64
		if err := tx.Table("achievement_category_associations").Where("category_id = ?", id).Count(&associations).Error; err != nil {
			return err
		}
		if associations > 0 {
			return operationalEditorConflict("Remove this category's achievement associations first")
		}
		return tx.Table("achievement_categories").Where("id = ?", id).Delete(nil).Error
	})
}

type achievementEditorLookupSpec struct {
	from       string
	idColumn   string
	labelExpr  string
	detailExpr string
	iconExpr   string
	baseWhere  string
	orderBy    string
}

func achievementEditorLookupSpecs() map[string]achievementEditorLookupSpec {
	return map[string]achievementEditorLookupSpec{
		"achievement": {from: "achievements", idColumn: "id", labelExpr: "name", detailExpr: "description", orderBy: "name, id"},
		"category":    {from: "achievement_categories", idColumn: "id", labelExpr: "name", detailExpr: "description", orderBy: "name, id"},
		"npc":         {from: "npc_types", idColumn: "id", labelExpr: "name", detailExpr: "CONCAT('Level ', level, ' race ', race)", orderBy: "name, id"},
		"task":        {from: "tasks", idColumn: "id", labelExpr: "title", detailExpr: "description", orderBy: "title, id"},
		"zone":        {from: "zone", idColumn: "zoneidnumber", labelExpr: "long_name", detailExpr: "short_name", baseWhere: "version = 0", orderBy: "long_name, zoneidnumber"},
		"item":        {from: "items", idColumn: "id", labelExpr: "Name", detailExpr: "CONCAT('Icon ', icon)", iconExpr: "icon", orderBy: "Name, id"},
		"recipe":      {from: "tradeskill_recipe", idColumn: "id", labelExpr: "name", detailExpr: "CONCAT('Tradeskill ', tradeskill, ', trivial ', trivial)", orderBy: "name, id"},
		"currency":    {from: "alternate_currency", idColumn: "id", labelExpr: "CONCAT('Currency ', id)", detailExpr: "CONCAT('Token item ', item_id)", orderBy: "id"},
		"title-set":   {from: "titles", idColumn: "title_set", labelExpr: "CONCAT_WS(' / ', NULLIF(prefix, ''), NULLIF(suffix, ''))", detailExpr: "CONCAT('Title row ', id)", baseWhere: "title_set > 0", orderBy: "title_set, id"},
	}
}

func (r *achievementEditorRepository) lookup(kind string, search string, ids []uint32, limit int) ([]achievementEditorLookupOption, error) {
	if limit < 1 {
		limit = 20
	}
	if limit > achievementEditorLookupLimit {
		limit = achievementEditorLookupLimit
	}
	search = strings.TrimSpace(search)
	if kind == "npc-name" {
		return r.lookupNPCNames(search, limit)
	}
	if kind == "race" {
		return r.lookupNPCRaces(search, ids, limit)
	}

	specs := achievementEditorLookupSpecs()
	spec, ok := specs[kind]
	if !ok {
		return nil, achievementEditorRequestError(400, "Unknown achievement lookup type")
	}
	if kind == "title-set" {
		return r.lookupTitleSets(search, ids, limit)
	}
	where := make([]string, 0)
	args := make([]interface{}, 0)
	if spec.baseWhere != "" {
		where = append(where, spec.baseWhere)
	}
	if len(ids) > 0 {
		where = append(where, spec.idColumn+" IN ?")
		args = append(args, ids)
	} else if search != "" {
		like := "%" + search + "%"
		if exactID, err := strconv.ParseUint(search, 10, 32); err == nil {
			where = append(where, "("+spec.idColumn+" = ? OR "+spec.labelExpr+" LIKE ?)")
			args = append(args, exactID, like)
		} else {
			where = append(where, spec.labelExpr+" LIKE ?")
			args = append(args, like)
		}
	} else {
		return make([]achievementEditorLookupOption, 0), nil
	}
	query := "SELECT CAST(" + spec.idColumn + " AS CHAR) AS id, " + spec.labelExpr + " AS label, " + spec.detailExpr + " AS detail"
	if spec.iconExpr != "" {
		query += ", " + spec.iconExpr + " AS icon_id"
	}
	query += " FROM " + spec.from
	if len(where) > 0 {
		query += " WHERE " + strings.Join(where, " AND ")
	}
	query += " ORDER BY " + spec.orderBy + " LIMIT ?"
	args = append(args, limit)
	rows := make([]achievementEditorLookupOption, 0)
	if err := r.db.Raw(query, args...).Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func achievementEditorTitleSetLookupQuery(db *gorm.DB, search string, ids []uint32) *gorm.DB {
	const labelExpression = "CONCAT_WS(' / ', NULLIF(prefix, ''), NULLIF(suffix, ''))"
	selected := db.Session(&gorm.Session{NewDB: true}).Table("titles").
		Select("title_set, MIN(id) AS id").
		Where("title_set > 0")
	if len(ids) > 0 {
		selected = selected.Where("title_set IN ?", ids)
	} else {
		like := "%" + search + "%"
		if exactID, err := strconv.ParseUint(search, 10, 32); err == nil {
			selected = selected.Where("title_set = ? OR "+labelExpression+" LIKE ?", exactID, like)
		} else {
			selected = selected.Where(labelExpression+" LIKE ?", like)
		}
	}
	selected = selected.Group("title_set")
	return db.Table("titles title_row").
		Select("CAST(title_row.title_set AS CHAR) AS id, "+
			"CONCAT_WS(' / ', NULLIF(title_row.prefix, ''), NULLIF(title_row.suffix, '')) AS label, "+
			"CONCAT('Title row ', title_row.id) AS detail").
		Joins("JOIN (?) selected_title_set ON selected_title_set.title_set = title_row.title_set AND selected_title_set.id = title_row.id", selected).
		Order("title_row.title_set, title_row.id")
}

func (r *achievementEditorRepository) lookupTitleSets(search string, ids []uint32, limit int) ([]achievementEditorLookupOption, error) {
	if len(ids) == 0 && search == "" {
		return make([]achievementEditorLookupOption, 0), nil
	}
	rows := make([]achievementEditorLookupOption, 0)
	if err := achievementEditorTitleSetLookupQuery(r.db, search, ids).Limit(limit).Scan(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

func (r *achievementEditorRepository) lookupNPCRaces(search string, ids []uint32, limit int) ([]achievementEditorLookupOption, error) {
	type row struct {
		ID    uint32 `gorm:"column:id"`
		Count int64  `gorm:"column:npc_count"`
	}
	query := r.db.Table("npc_types").Select("race AS id, COUNT(*) AS npc_count").Where("race > 0")
	if len(ids) > 0 {
		query = query.Where("race IN ?", ids)
	} else if search != "" {
		if id, err := strconv.ParseUint(search, 10, 32); err == nil {
			query = query.Where("race = ?", id)
		} else {
			return make([]achievementEditorLookupOption, 0), nil
		}
	} else {
		return make([]achievementEditorLookupOption, 0), nil
	}
	rows := make([]row, 0)
	if err := query.Group("race").Order("race").Limit(limit).Scan(&rows).Error; err != nil {
		return nil, err
	}
	result := make([]achievementEditorLookupOption, 0, len(rows))
	for _, item := range rows {
		result = append(result, achievementEditorLookupOption{
			ID: strconv.FormatUint(uint64(item.ID), 10), Label: fmt.Sprintf("NPC race %d", item.ID),
			Detail: fmt.Sprintf("%d NPC type rows currently use this race", item.Count),
		})
	}
	return result, nil
}

func (r *achievementEditorRepository) lookupNPCNames(search string, limit int) ([]achievementEditorLookupOption, error) {
	if search == "" {
		return make([]achievementEditorLookupOption, 0), nil
	}
	type row struct {
		ID   uint32 `gorm:"column:id"`
		Name string `gorm:"column:name"`
		Race uint32 `gorm:"column:race"`
	}
	rows := make([]row, 0)
	like := "%" + search + "%"
	query := r.db.Table("npc_types").Select("id, name, race")
	if id, err := strconv.ParseUint(search, 10, 32); err == nil {
		query = query.Where("id = ? OR name LIKE ?", id, like)
	} else {
		query = query.Where("name LIKE ?", like)
	}
	if err := query.Order("name, id").Limit(limit).Scan(&rows).Error; err != nil {
		return nil, err
	}
	result := make([]achievementEditorLookupOption, 0, len(rows))
	for _, item := range rows {
		canonical := achievementCanonicalNPCName(item.Name)
		hash := achievementCanonicalNPCNameHash(item.Name)
		result = append(result, achievementEditorLookupOption{
			ID: strconv.FormatUint(uint64(hash), 10), Label: item.Name,
			Detail: fmt.Sprintf("NPC %d - canonical %q - race %d", item.ID, canonical, item.Race),
		})
	}
	return result, nil
}
