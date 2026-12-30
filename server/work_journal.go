package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strings"
	"time"
	"unicode/utf16"
)

const journalMaxRows = 500
const journalMaxBody = 12 << 20
const journalContentType = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"

type journalRow struct {
	CardID      int64  `json:"card_id"`
	Date        string `json:"date"`
	Executor    string `json:"executor"`
	Applicant   string `json:"applicant"`
	Equipment   string `json:"equipment"`
	Description string `json:"description"`
}

func decodeJournal(r io.Reader) ([]journalRow, error) {
	var payload struct {
		Rows []journalRow `json:"rows"`
	}
	d := json.NewDecoder(r)
	d.DisallowUnknownFields()
	if err := d.Decode(&payload); err != nil {
		return nil, err
	}
	if err := d.Decode(new(any)); err != io.EOF {
		return nil, errors.New("trailing JSON")
	}
	if len(payload.Rows) < 1 || len(payload.Rows) > journalMaxRows {
		return nil, errors.New("select between 1 and 500 cards")
	}
	seen := make(map[int64]bool, len(payload.Rows))
	for _, row := range payload.Rows {
		if row.CardID <= 0 || seen[row.CardID] {
			return nil, errors.New("invalid or duplicate card id")
		}
		seen[row.CardID] = true
		if row.Date != "" {
			if _, err := journalDate(row.Date); err != nil {
				return nil, err
			}
		}
		for _, v := range []string{row.Executor, row.Applicant, row.Equipment, row.Description} {
			if len(utf16.Encode([]rune(v))) > 32767 {
				return nil, errors.New("cell too long")
			}
			for _, c := range v {
				if c < 0x20 && c != '\n' && c != '\r' && c != '\t' || c == 0xfffe || c == 0xffff {
					return nil, errors.New("invalid character")
				}
			}
		}
		if strings.TrimSpace(row.Description) == "" {
			return nil, errors.New("description required")
		}
	}
	return payload.Rows, nil
}

// Excel dates use the 1900 calendar, including its historical leap-year bug.
func journalDate(v string) (int64, error) {
	d, err := time.Parse("2006-01-02", v)
	if err != nil || d.Year() < 1900 || d.Year() > 9999 {
		return 0, errors.New("invalid date")
	}
	n := d.Unix()/86400 - time.Date(1899, 12, 31, 0, 0, 0, 0, time.UTC).Unix()/86400
	if !d.Before(time.Date(1900, 3, 1, 0, 0, 0, 0, time.UTC)) {
		n++
	}
	return n, nil
}

func (a *api) handleWorkJournal(w http.ResponseWriter, r *http.Request, s boardScope) {
	w.Header().Set("Cache-Control", "private, no-store")
	rows, err := decodeJournal(http.MaxBytesReader(w, r.Body, journalMaxBody))
	if err != nil {
		writeError(w, http.StatusBadRequest, "invalid journal rows")
		return
	}
	ids := make([]int64, len(rows))
	for i, row := range rows {
		ids[i] = row.CardID
	}
	// A fresh, read-only, board-scoped snapshot covers active and archived cards.
	tx, err := a.archiveTx(r.Context(), s, false)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	defer tx.Rollback()
	var count int
	err = tx.QueryRowContext(r.Context(), `select count(*) from cards c left join lists l on l.id=c.list_id
  where coalesce(c.archived_board_id,l.board_id)=$1 and c.id=any($2::bigint[])`, s.boardID, ids).Scan(&count)
	if err != nil {
		a.archiveError(w, err)
		return
	}
	if count != len(rows) {
		writeError(w, http.StatusConflict, "selected cards changed; refresh")
		return
	}
	if err = tx.Commit(); err != nil {
		a.archiveError(w, err)
		return
	}
	data, err := workJournalXLSX(rows)
	if err != nil {
		a.log.Error("work journal export", "err", err)
		writeError(w, 500, "export failed")
		return
	}
	w.Header().Set("Content-Type", journalContentType)
	w.Header().Set("Content-Disposition", `attachment; filename="work-journal.xlsx"; filename*=UTF-8''%D0%96%D1%83%D1%80%D0%BD%D0%B0%D0%BB%20%D1%80%D0%B0%D0%B1%D0%BE%D1%82.xlsx`)
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Write(data)
}

// The journal is a minimal OOXML workbook. Text is always inlineStr, never a
// formula, even if a user enters a leading =, +, - or @. The uploaded journal
// was a layout reference only; no existing records or metadata are embedded.
func workJournalXLSX(rows []journalRow) ([]byte, error) {
	var buf bytes.Buffer
	z := zip.NewWriter(&buf)
	add := func(name, content string) error {
		f, err := z.Create(name)
		if err != nil {
			return err
		}
		_, err = f.Write([]byte(content))
		return err
	}
	const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
	const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
	const decl = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`
	files := [][2]string{
		{"[Content_Types].xml", decl + `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`},
		{"_rels/.rels", decl + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="` + rel + `/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
		{"xl/workbook.xml", decl + `<workbook xmlns="` + ns + `" xmlns:r="` + rel + `"><sheets><sheet name="Лист1" sheetId="1" r:id="rId1"/></sheets></workbook>`},
		{"xl/_rels/workbook.xml.rels", decl + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="` + rel + `/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="` + rel + `/styles" Target="styles.xml"/></Relationships>`},
		{"xl/styles.xml", decl + `<styleSheet xmlns="` + ns + `"><numFmts count="1"><numFmt numFmtId="164" formatCode="dd.mm.yyyy"/></numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="2"><border/><border><left style="thin"><color rgb="FF000000"/></left><right style="thin"><color rgb="FF000000"/></right><top style="thin"><color rgb="FF000000"/></top><bottom style="thin"><color rgb="FF000000"/></bottom></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="164" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="0" fontId="0" fillId="0" borderId="1" xfId="0" applyAlignment="1"><alignment horizontal="center" vertical="center" wrapText="1"/></xf><xf numFmtId="49" fontId="0" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment horizontal="justify" vertical="center" wrapText="1"/></xf></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`},
	}
	for _, file := range files {
		if err := add(file[0], file[1]); err != nil {
			return nil, err
		}
	}
	var s bytes.Buffer
	fmt.Fprintf(&s, decl+`<worksheet xmlns="%s"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:E%d"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols><col min="1" max="1" width="12.42578125" customWidth="1"/><col min="2" max="2" width="13.85546875" customWidth="1"/><col min="3" max="3" width="17" customWidth="1"/><col min="4" max="4" width="21.5703125" customWidth="1"/><col min="5" max="5" width="81" customWidth="1"/></cols><sheetData>`, ns, len(rows)+1)
	cell := func(col byte, n, style int, text string) {
		fmt.Fprintf(&s, `<c r="%c%d" s="%d" t="inlineStr"><is><t xml:space="preserve">`, col, n, style)
		_ = xml.EscapeText(&s, []byte(text))
		s.WriteString("</t></is></c>")
	}
	s.WriteString(`<row r="1" ht="22" customHeight="1">`)
	for i, h := range []string{"Дата", "Исполнитель", "Заявитель", "Оборудование", "Описание работ"} {
		cell(byte('A'+i), 1, 1, h)
	}
	s.WriteString("</row>")
	for i, r := range rows {
		n := i + 2
		lines := 1
		for j, v := range []string{r.Executor, r.Applicant, r.Equipment, r.Description} {
			width := []int{12, 15, 19, 75}[j]
			cnt := 0
			for _, line := range strings.Split(v, "\n") {
				cnt += int(math.Max(1, math.Ceil(float64(len([]rune(line)))/float64(width))))
			}
			if cnt > lines {
				lines = cnt
			}
		}
		ht := int(math.Min(409, math.Max(30, float64(lines*15+5))))
		fmt.Fprintf(&s, `<row r="%d" ht="%d" customHeight="1">`, n, ht)
		if r.Date != "" {
			serial, err := journalDate(r.Date)
			if err != nil {
				return nil, err
			}
			fmt.Fprintf(&s, `<c r="A%d" s="2"><v>%d</v></c>`, n, serial)
		} else {
			cell('A', n, 2, "")
		}
		cell('B', n, 3, r.Executor)
		cell('C', n, 3, r.Applicant)
		cell('D', n, 3, r.Equipment)
		cell('E', n, 4, r.Description)
		s.WriteString("</row>")
	}
	fmt.Fprintf(&s, `</sheetData><autoFilter ref="A1:E%d"/><pageMargins left="0.25" right="0.25" top="0.5" bottom="0.5" header="0.2" footer="0.2"/><pageSetup orientation="portrait" paperSize="9" fitToWidth="1" fitToHeight="0"/></worksheet>`, len(rows)+1)
	if err := add("xl/worksheets/sheet1.xml", s.String()); err != nil {
		return nil, err
	}
	if err := z.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
