package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"strings"
)

// Identifiers only. The UI supplies fixed SVG paths locally; neither the
// database nor HTTP accepts markup, style strings, URLs, or arbitrary glyphs.
const iconShapeNames = `folder briefcase check clock flag bolt bug code tool chart person group star book calendar clipboard target settings mail globe home shield lock heart bookmark search lightbulb rocket tag warning question info
plc sensor gauge calibration cabinet electrical circuit relay motor pump valve factory conveyor robot-arm hard-hat blueprint compass ruler caliper level tripod survey contour quarry mountain drill cube layers grid polyline arc coordinates terminal database server cloud download upload git-branch package shield-check translate language monitor smartphone browser film clapperboard camera video microphone headphones music-note speaker play subtitles map map-pin building bridge road tree leaf animal water landscape palette image aperture sparkles wand portrait eye chat brain network bot memory workflow key fingerprint document spreadsheet checklist inbox archive bell wallet
music-band phone message pulse alarm scale truck weighbridge resume portfolio domain graduation-cap`

var iconSchema = func() string {
	shapes := "'','" + strings.Join(strings.Fields(iconShapeNames), "','") + "'"
	var sql strings.Builder
	for _, table := range []string{"boards", "lists", "cards"} {
		sql.WriteString("alter table " + table + " add column if not exists icon text not null default '';\n")
		sql.WriteString("alter table " + table + " add column if not exists icon_color text not null default '';\n")
		// DDL is transactional. Preserve the original constraint name so an
		// earlier application revision can start without narrowing allowed
		// values or rejecting rows written by the newer revision. The comment
		// fingerprints the precise catalog, avoiding a table rescan on every
		// startup while allowing the next catalog expansion to migrate safely.
		name := table + "_icon_shape"
		fingerprint := fmt.Sprintf("trellolite-icon-catalog-sha256:%x", sha256.Sum256([]byte(shapes)))
		sql.WriteString("do $$ begin if not exists (select 1 from pg_constraint c where c.conrelid='" + table + "'::regclass and c.conname='" + name + "' and obj_description(c.oid,'pg_constraint')='" + fingerprint + "') then " +
			"alter table " + table + " drop constraint if exists " + name + "; alter table " + table + " add constraint " + name + " check(icon in (" + shapes + ")); " +
			"comment on constraint " + name + " on " + table + " is '" + fingerprint + "'; end if; end $$;\n")
		sql.WriteString("do $$ begin alter table " + table + " add constraint " + table + "_icon_tint check(icon_color='' or (char_length(icon_color)=7 and icon_color ~ '^#[0-9a-f]{6}$')); exception when duplicate_object then null; end $$;\n")
	}
	return sql.String()
}()

// Distinguish omission from explicit clearing (""), and reject null or any
// non-string instead of silently treating it as an omitted field.
type iconField struct{ value *string }

func (p *iconField) UnmarshalJSON(raw []byte) error {
	if len(raw) == 0 || raw[0] != '"' {
		return badInput
	}
	var v string
	if err := json.Unmarshal(raw, &v); err != nil {
		return badInput
	}
	p.value = &v
	return nil
}

type iconPatch struct {
	Icon      iconField `json:"icon"`
	IconColor iconField `json:"icon_color"`
}

func (p iconPatch) empty() bool { return p.Icon.value == nil && p.IconColor.value == nil }

func (p iconPatch) validate() error {
	if p.Icon.value != nil && *p.Icon.value != "" {
		ok := false
		for _, name := range strings.Fields(iconShapeNames) {
			if name == *p.Icon.value {
				ok = true
				break
			}
		}
		if !ok {
			return badInput
		}
	}
	return agentColor(p.IconColor.value)
}
