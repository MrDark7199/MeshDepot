package printmeta

import (
	"archive/zip"
	"encoding/json"
	"encoding/xml"
	"io"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"

	"meshdepot/internal/gcode"
)

// maxProjectPart is far above what a slicer writes, and guards against a crafted
// archive.
const maxProjectPart = 8 << 20

// No printer takes this many filaments, and no name is this long.
const (
	maxFilaments = 64
	maxNameRunes = 120
)

func isThreeMF(filename string) bool { return extension(filename) == ".3mf" }

// parseThreeMF reads the settings a slicer keeps in its project file. Print time
// and filament use are only there when the project was saved sliced; a plain 3MF
// model carries nothing at all.
func parseThreeMF(filename string, source io.ReaderAt, size int64) map[string]any {
	archive, failure := zip.NewReader(source, size)
	if failure != nil {
		return nil
	}
	if settings := zipPart(archive, "Metadata/project_settings.config"); settings != nil {
		return parseBambuProject(filename, settings,
			zipPart(archive, "Metadata/model_settings.config"), zipPart(archive, "Metadata/slice_info.config"))
	}
	if settings := zipPart(archive, "Metadata/Slic3r_PE.config"); settings != nil {
		// The same comment block PrusaSlicer appends to its G-code.
		if strings.Contains(string(settings), "; printer_technology = SLA") {
			return nil
		}
		return gcode.Parse(settings)
	}
	return nil
}

func zipPart(archive *zip.Reader, name string) []byte {
	for _, entry := range archive.File {
		if !strings.EqualFold(entry.Name, name) {
			continue
		}
		handle, failure := entry.Open()
		if failure != nil {
			return nil
		}
		defer handle.Close()
		data, failure := io.ReadAll(io.LimitReader(handle, maxProjectPart+1))
		if failure != nil || len(data) > maxProjectPart {
			return nil
		}
		return data
	}
	return nil
}

type xmlPair struct {
	Key   string `xml:"key,attr"`
	Value string `xml:"value,attr"`
}

type xmlPairs []xmlPair

func (pairs xmlPairs) get(key string) string {
	for _, pair := range pairs {
		if pair.Key == key {
			return pair.Value
		}
	}
	return ""
}

// bambuModel is model_settings.config: which filament the parts use, and what
// lies on which plate.
type bambuModel struct {
	Objects []struct {
		Metadata xmlPairs `xml:"metadata"`
		Parts    []struct {
			Metadata xmlPairs `xml:"metadata"`
		} `xml:"part"`
	} `xml:"object"`
	Plates []struct {
		Instances []struct{} `xml:"model_instance"`
	} `xml:"plate"`
}

// bambuSlice is slice_info.config: one plate for every one that is sliced.
type bambuSlice struct {
	Header xmlPairs `xml:"header>header_item"`
	Plates []struct {
		Metadata  xmlPairs `xml:"metadata"`
		Filaments []struct {
			ID     int    `xml:"id,attr"`
			Type   string `xml:"type,attr"`
			Meters string `xml:"used_m,attr"`
			Grams  string `xml:"used_g,attr"`
		} `xml:"filament"`
	} `xml:"plate"`
}

// parseBambuProject reads projects of Bambu Studio and OrcaSlicer, which share
// one format.
func parseBambuProject(filename string, settingsJSON, modelXML, sliceXML []byte) map[string]any {
	var settings bambuSettings
	if json.Unmarshal(settingsJSON, &settings) != nil {
		return nil
	}
	// Damaged parts leave these empty; the settings alone are worth showing.
	var model bambuModel
	var slice bambuSlice
	_ = xml.Unmarshal(modelXML, &model)
	_ = xml.Unmarshal(sliceXML, &slice)

	result := map[string]any{}
	settings.putNumber(result, "layer_height", "layer_height", 0)
	settings.putNumber(result, "first_layer_height", "initial_layer_print_height", 0)
	settings.putNumber(result, "infill", "sparse_infill_density", 0)
	settings.putNumber(result, "nozzle_diameter", "nozzle_diameter", 0)
	if printer := settings.at("printer_model", 0); printer != "" {
		result["printer"] = shorten(printer)
	}
	if version := slice.Header.get("OrcaSlicer-Version"); version != "" {
		result["slicer"] = shorten("OrcaSlicer " + version)
	} else if version := slice.Header.get("X-BBL-Client-Version"); version != "" {
		result["slicer"] = shorten("Bambu Studio " + version)
	}

	plates := 0
	for _, plate := range model.Plates {
		if len(plate.Instances) > 0 {
			plates++
		}
	}
	// A .gcode.3mf holds the job of the plates it was exported with, whatever else
	// was in the project. Anywhere else, a sum that leaves plates out would be
	// taken for the whole.
	isJob := strings.HasSuffix(strings.ToLower(filename), ".gcode.3mf")
	used := map[int]bool{}
	if len(slice.Plates) > 0 && (isJob || len(slice.Plates) >= plates) {
		plates = len(slice.Plates)
		var seconds, grams, meters float64
		for _, plate := range slice.Plates {
			seconds += number(plate.Metadata.get("prediction"))
			grams += number(plate.Metadata.get("weight"))
			for _, filament := range plate.Filaments {
				used[filament.ID] = true
				meters += number(filament.Meters)
			}
		}
		if seconds > 0 {
			result["print_time"] = gcode.FormatDuration(int(seconds))
		}
		if grams > 0 {
			result["filament_used_g"] = math.Round(grams*100) / 100
		}
		if meters > 0 {
			result["filament_used_m"] = math.Round(meters*100) / 100
		}
	} else {
		for _, object := range model.Objects {
			own := object.Metadata.get("extruder")
			if len(object.Parts) == 0 {
				used[int(number(own))] = true
			}
			for _, part := range object.Parts {
				if extruder := part.Metadata.get("extruder"); number(extruder) > 0 {
					used[int(number(extruder))] = true
				} else {
					used[int(number(own))] = true
				}
			}
		}
	}
	if plates > 1 {
		result["plates"] = float64(plates)
	}

	// Filaments are counted from 1; 0 means the default, which is the first.
	var filaments []int
	names := settings.list("filament_type")
	count := min(len(names), maxFilaments)
	for _, id := range slices.Sorted(maps.Keys(used)) {
		if id > count {
			break
		}
		if index := max(id, 1) - 1; index < count && !slices.Contains(filaments, index) {
			filaments = append(filaments, index)
		}
	}
	if len(filaments) == 0 {
		filaments = []int{0}
	}
	var types []string
	for _, index := range filaments {
		if index >= len(names) {
			continue
		}
		if name := strings.TrimSpace(names[index]); name != "" && !slices.Contains(types, name) {
			types = append(types, name)
		}
	}
	if len(types) > 0 {
		result["filament_type"] = shorten(strings.Join(types, ", "))
	}
	settings.putNumber(result, "nozzle_temp", "nozzle_temperature", filaments[0])
	if key := bedTemperatureKeys[strings.ToLower(settings.at("curr_bed_type", 0))]; key != "" {
		settings.putNumber(result, "bed_temp", key, filaments[0])
	}
	return result
}

// Every filament has one bed temperature for each kind of plate.
var bedTemperatureKeys = map[string]string{
	"cool plate":                 "cool_plate_temp",
	"engineering plate":          "eng_plate_temp",
	"high temp plate":            "hot_plate_temp",
	"textured pei plate":         "textured_plate_temp",
	"textured cool plate":        "textured_cool_plate_temp",
	"supertack plate":            "supertack_plate_temp",
	"cool plate (supertack)":     "supertack_plate_temp",
	"bambu cool plate supertack": "supertack_plate_temp",
}

// bambuSettings is project_settings.config. A value is a text or a list of them,
// one for each filament or nozzle.
type bambuSettings map[string]any

func (settings bambuSettings) list(key string) []string {
	switch value := settings[key].(type) {
	case string:
		return []string{value}
	case []any:
		texts := make([]string, len(value))
		for index, item := range value {
			texts[index], _ = item.(string)
		}
		return texts
	}
	return nil
}

// at returns the value of one filament. Printers with several kinds of nozzle
// keep that many values for each filament, one after the other.
func (settings bambuSettings) at(key string, filament int) string {
	values := settings.list(key)
	if count := len(settings.list("filament_type")); filament > 0 && count > 0 && len(values)%count == 0 {
		filament *= len(values) / count
	}
	if filament >= len(values) {
		filament = 0
	}
	if len(values) == 0 {
		return ""
	}
	return strings.TrimSpace(values[filament])
}

func (settings bambuSettings) putNumber(result map[string]any, name, key string, filament int) {
	text := settings.at(key, filament)
	if text == "" {
		return
	}
	// 0 °C or 0 mm means "not set"; no infill is a choice.
	if value := number(strings.TrimSuffix(text, "%")); value > 0 || (name == "infill" && (text == "0%" || text == "0")) {
		result[name] = value
	}
}

func shorten(name string) string {
	if runes := []rune(name); len(runes) > maxNameRunes {
		return string(runes[:maxNameRunes]) + "…"
	}
	return name
}

// number is 0 for anything that is not a sensible figure.
func number(text string) float64 {
	value, failure := strconv.ParseFloat(strings.TrimSpace(text), 64)
	if failure != nil || math.IsNaN(value) || value < 0 || value > 1e9 {
		return 0
	}
	return value
}
