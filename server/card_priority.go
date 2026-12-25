package main

import "errors"

// A separate column lets older clients write cards without resetting priorities.
const cardPrioritySchema = `alter table cards add column if not exists priority smallint not null default 0 check (priority between 0 and 4);`

// Omitted means keep on update (zero on create); explicit zero clears. Reject
// null, strings and fractions instead of treating malformed values as "unset".
type optionalCardPriority struct{ value *int }

func (p *optionalCardPriority) UnmarshalJSON(raw []byte) error {
	if len(raw) != 1 || raw[0] < '0' || raw[0] > '4' {
		return errors.New("priority must be an integer from 0 to 4")
	}
	n := int(raw[0] - '0')
	p.value = &n
	return nil
}
