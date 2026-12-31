package pwmx

import (
	"encoding/binary"
	"errors"
	"testing"
)

// syntheticFile claims a resolution and repeats one layer, checkerboard or
// solid, as often as asked.
func syntheticFile(width, height uint32, layers int, runs []uint16) *File {
	raw := make([]byte, len(runs)*2)
	for index, run := range runs {
		binary.BigEndian.PutUint16(raw[index*2:], run)
	}
	file := &File{Header: Header{ResolutionX: width, ResolutionY: height, PixelSizeUm: 50, LayerHeight: 0.05}, raw: raw}
	for index := 0; index < layers; index++ {
		file.Layers = append(file.Layers, LayerDef{DataLength: uint32(len(raw))})
	}
	// Room for every layer to have had its own copy.
	file.raw = append(raw, make([]byte, len(raw)*layers/4)...)
	return file
}

func TestAnImpossibleResolutionIsRefused(t *testing.T) {
	for _, size := range [][2]uint32{{1 << 31, 1 << 31}, {maxResolution + 1, 100}, {100, 4294967295}} {
		if _, _, failure := syntheticFile(size[0], size[1], 40, []uint16{0xF010}).ReconstructSTLMarchingCubes(DefaultMeshOptions()); !errors.Is(failure, errResolution) {
			t.Fatalf("%v: %v", size, failure)
		}
	}
}

func TestALargePrintIsSampledMoreCoarsely(t *testing.T) {
	file := syntheticFile(24000, 24000, 4000, nil)
	options, failure := file.fitted(DefaultMeshOptions())
	if failure != nil {
		t.Fatal(failure)
	}
	cells := 24000 / options.XYStep * (24000 / options.XYStep)
	if voxels := cells * (4000 / options.ZStep); cells > maxCells || voxels > maxVoxels {
		t.Fatalf("%+v still asks for %d voxels", options, voxels)
	}
	if usual, _ := syntheticFile(3840, 2400, 1389, nil).fitted(DefaultMeshOptions()); usual != DefaultMeshOptions() {
		t.Fatalf("an ordinary print lost detail: %+v", usual)
	}
}

func TestTooManyTrianglesFallBackToLessDetail(t *testing.T) {
	// Stripes one sampling cell wide: every cell border becomes a surface.
	var runs []uint16
	const width, height = 4800, 2400
	for row := 0; row < height; row++ {
		for column := 0; column < width; column += 12 {
			on, off := uint16(0xF006), uint16(0x0006)
			if row/6%2 == 1 {
				on, off = off, on
			}
			runs = append(runs, on, off)
		}
	}
	stl, stats, failure := syntheticFile(width, height, 64, runs).ReconstructSTLMarchingCubes(DefaultMeshOptions())
	if failure != nil {
		t.Fatal(failure)
	}
	if stats.Triangles > maxTriangles || len(stl) != 84+50*stats.Triangles ||
		binary.LittleEndian.Uint32(stl[80:]) != uint32(stats.Triangles) {
		t.Fatalf("%d triangles in %d bytes", stats.Triangles, len(stl))
	}
	if full := width / DefaultMeshOptions().XYStep; stats.NX >= full {
		t.Fatalf("not coarsened: %d cells across", stats.NX)
	}
}

func TestLayersSharingOneBlockOfDataAreRefused(t *testing.T) {
	file := syntheticFile(200, 200, 1000, []uint16{0xF010, 0x0010})
	file.raw = file.raw[:4]
	if _, _, failure := file.ReconstructSTLMarchingCubes(DefaultMeshOptions()); !errors.Is(failure, errOverlapping) {
		t.Fatal(failure)
	}
}
