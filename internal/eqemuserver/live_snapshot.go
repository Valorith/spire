package eqemuserver

import (
	"bytes"
	"encoding/json"
	"errors"
	"strconv"
)

const liveFrameLimit = 4 << 20

// The producer alone owns this state. Reconstruct a baseline only for new
// viewers, without resetting the zone's cursor or holding the hub lock.
type liveSnapshot struct {
	actors     map[uint16]*liveRow
	size       int
	playActive *bool
}

func (s *liveSnapshot) samePlayState(active *bool) bool {
	if active == nil || s.playActive == nil {
		return active == s.playActive
	}
	return *active == *s.playActive
}

// Keep the original numeric spelling and escaped name. A movement frame
// replaces just x,y,z,heading, with no per-actor decode or re-encoding.
type liveRow struct {
	prefix, position, suffix []byte
}

func (r *liveRow) size() int {
	return len(r.prefix) + len(r.position) + len(r.suffix)
}

func encodeLiveFrame(frame liveFrame) ([]byte, error) {
	data, err := json.Marshal(frame)
	if err != nil {
		return nil, err
	}
	if len(data)+1 > liveFrameLimit {
		return nil, errors.New("live frame exceeds byte limit")
	}
	return append(data, '\n'), nil
}

func (s *liveSnapshot) fits(seq uint32) bool {
	// Count the full NDJSON envelope, the current cursor and one comma
	// between adjacent rows. Even an idle sample can add a cursor digit.
	const envelope = len(`{"status":"ok","seq":0,"full":true,"changes":[],"removed":[]}`+"\n") - 1
	var digits [10]byte
	n := len(strconv.AppendUint(digits[:0], uint64(seq), 10))
	if s.playActive != nil {
		n += len(`,"play_active":`) + len(strconv.FormatBool(*s.playActive))
	}
	return envelope+n+s.size+max(len(s.actors)-1, 0) <= liveFrameLimit
}

// Called after json.Marshal validates the JSON. Both the snapshot and
// socket are discarded if a row violates the zone protocol.
func (s *liveSnapshot) apply(frame liveFrame) bool {
	s.playActive = frame.PlayActive
	if frame.Full {
		clear(s.actors)
		s.size = 0
		if s.actors == nil {
			s.actors = make(map[uint16]*liveRow)
		}
	} else if s.actors == nil {
		return false
	}
	if len(frame.Removed) > 2 {
		var ids []uint16
		if json.Unmarshal(frame.Removed, &ids) != nil {
			return false
		}
		for _, id := range ids {
			if row := s.actors[id]; row != nil {
				s.size -= row.size()
				delete(s.actors, id)
			}
		}
	}
	rows := bytes.TrimSpace(frame.Changes)
	if len(rows) < 2 || rows[0] != '[' || rows[len(rows)-1] != ']' {
		return false
	}
	rows = rows[1 : len(rows)-1]
	for len(rows) > 0 {
		rows = bytes.TrimSpace(rows)
		if len(rows) == 0 {
			break
		}
		id, start, end, n := splitLiveRow(rows)
		// Coordinates are four float32 values. Bound the reusable buffer
		// even if a shorter update later replaces an unusually long one.
		if id == 0 || end-start > 128 {
			return false
		}
		row := s.actors[id]
		if n == end+1 { // motion ends at the closing bracket, with no metadata
			if row == nil || frame.Full {
				return false
			}
			s.size -= len(row.position)
			row.position = append(row.position[:0], rows[start:end]...)
			s.size += len(row.position)
		} else {
			if row == nil {
				row = &liveRow{}
				s.actors[id] = row
			} else {
				s.size -= row.size()
			}
			// A small replacement must never pin an entire repop frame.
			// Limit the position slice so appending cannot overwrite metadata.
			data := rows[:n]
			// The zone emits compact rows. Only HTML-sensitive characters
			// and Unicode line separators in names expand in encoding/json.
			if bytes.IndexAny(data, "<>&") >= 0 || bytes.Contains(data, []byte("\u2028")) || bytes.Contains(data, []byte("\u2029")) {
				var err error
				data, err = json.Marshal(json.RawMessage(data))
				if err != nil {
					return false
				}
				_, start, end, _ = splitLiveRow(data)
			} else {
				data = bytes.Clone(data)
			}
			*row = liveRow{data[:start], data[start:end:end], data[end:]}
			s.size += row.size()
		}
		if s.size > liveFrameLimit {
			return false
		}
		rows = bytes.TrimSpace(rows[n:])
		if len(rows) > 0 {
			rows = rows[1:] // separator
		}
	}
	return s.fits(frame.Seq)
}

// The zone emits five-field movement rows or seventeen fields of actor
// data with an optional combat flag. Only the name can contain escaped
// delimiters. Preserve the flag in the suffix across movement updates.
func splitLiveRow(data []byte) (id uint16, start, end, n int) {
	if len(data) < 2 || data[0] != '[' {
		return 0, 0, 0, 0
	}
	comma := bytes.IndexByte(data, ',')
	if comma < 2 {
		return 0, 0, 0, 0
	}
	key, err := strconv.ParseUint(string(bytes.TrimSpace(data[1:comma])), 10, 16)
	if err != nil || key == 0 {
		return 0, 0, 0, 0
	}
	// Zero-based wire columns in zone/live_positions.h. Motion rows
	// omit kind and the metadata following heading.
	const (
		fullX         = 2
		motionHeading = 4
		fullName      = 6
		fullActions   = 16
		fullCombat    = 17
	)
	field, name, combatStart := 1, false, 0
	for i := comma + 1; i < len(data); i++ {
		switch data[i] {
		case ',':
			field++
			if field == fullX {
				start = i + 1
			} else if field == fullName {
				end = i
			} else if field == fullCombat {
				combatStart = i + 1
			}
		case '"':
			if field != fullName {
				return 0, 0, 0, 0
			}
			name = true
			for i++; i < len(data) && data[i] != '"'; i++ {
				if data[i] == '\\' {
					i++
				}
			}
		case ']':
			if field == motionHeading {
				return uint16(key), comma + 1, i, i + 1
			}
			if field == fullActions && name {
				return uint16(key), start, end, i + 1
			}
			if field == fullCombat && name {
				flag := bytes.TrimSpace(data[combatStart:i])
				if len(flag) == 1 && (flag[0] == '0' || flag[0] == '1') {
					return uint16(key), start, end, i + 1
				}
			}
			return 0, 0, 0, 0
		case '[', '{', 'n', 'f', 't':
			return 0, 0, 0, 0
		}
	}
	return 0, 0, 0, 0
}

func (s *liveSnapshot) full(seq uint32) ([]byte, error) {
	rows := make([]byte, 1, s.size+len(s.actors)+2)
	rows[0] = '['
	for _, row := range s.actors {
		if len(rows) > 1 {
			rows = append(rows, ',')
		}
		rows = append(rows, row.prefix...)
		rows = append(rows, row.position...)
		rows = append(rows, row.suffix...)
	}
	return encodeLiveFrame(liveFrame{
		Status: "ok", Seq: seq, Full: true, PlayActive: s.playActive,
		Changes: append(rows, ']'), Removed: json.RawMessage("[]"),
	})
}
