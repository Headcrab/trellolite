package main

import (
	"encoding/json"
	"strings"
)

// Identifiers only. The UI supplies fixed SVG paths locally; neither the
// database nor HTTP accepts markup, style strings, URLs, or arbitrary glyphs.
const iconShapeNames = "folder briefcase check clock flag bolt bug code tool chart person group star book calendar clipboard target settings mail globe home shield lock heart bookmark search lightbulb rocket tag warning question info"

var iconSchema = func() string {
	shapes := "'','" + strings.Join(strings.Fields(iconShapeNames), "','") + "'"
	var sql strings.Builder
	for _, table := range []string{"boards", "lists", "cards"} {
		sql.WriteString("alter table " + table + " add column if not exists icon text not null default '';\n")
		sql.WriteString("alter table " + table + " add column if not exists icon_color text not null default '';\n")
		sql.WriteString("do $$ begin alter table " + table + " add constraint " + table + "_icon_shape check(icon in (" + shapes + ")); exception when duplicate_object then null; end $$;\n")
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
